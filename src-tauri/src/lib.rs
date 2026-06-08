mod catalog;
mod gpx;
mod matcher;
mod xmp;

use anyhow::{Context, Result};
use catalog::load_photos;
use gpx::load_tracks;
use matcher::{match_photos, MatchSettings};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use xmp::write_sidecar;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeRequest {
    catalog_path: String,
    gpx_paths: Vec<String>,
    extensions: Vec<String>,
    max_gap_seconds: i64,
    camera_offset_minutes: i64,
    include_with_gps: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteRequest {
    catalog_path: String,
    gpx_paths: Vec<String>,
    extensions: Vec<String>,
    max_gap_seconds: i64,
    camera_offset_minutes: i64,
    include_with_gps: bool,
    output_dir: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeResponse {
    total_catalog_photos: usize,
    candidate_count: usize,
    matched_count: usize,
    skipped_existing_gps: usize,
    missing_file_count: usize,
    track_point_count: usize,
    track_bounds: Option<Bounds>,
    photos: Vec<PhotoMatchView>,
    track_points: Vec<TrackPointView>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteResponse {
    written_count: usize,
    skipped_count: usize,
    manifest_path: String,
    report_path: String,
    items: Vec<WriteItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    min_lat: f64,
    max_lat: f64,
    min_lon: f64,
    max_lon: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackPointView {
    lat: f64,
    lon: f64,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PhotoMatchView {
    id: i64,
    path: String,
    base_name: String,
    extension: String,
    capture_time: String,
    has_gps: bool,
    file_exists: bool,
    xmp_path: String,
    xmp_exists: bool,
    status: String,
    lat: Option<f64>,
    lon: Option<f64>,
    elevation: Option<f64>,
    time_delta_seconds: Option<i64>,
    message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteItem {
    photo_path: String,
    xmp_path: String,
    backup_path: Option<String>,
    status: String,
    message: String,
}

#[tauri::command]
fn analyze(req: AnalyzeRequest) -> Result<AnalyzeResponse, String> {
    analyze_inner(&req).map_err(format_error)
}

#[tauri::command]
fn write_xmp(req: WriteRequest) -> Result<WriteResponse, String> {
    write_xmp_inner(&req).map_err(format_error)
}

fn analyze_inner(req: &AnalyzeRequest) -> Result<AnalyzeResponse> {
    let extensions = normalize_extensions(&req.extensions);
    let photos = load_photos(&req.catalog_path).context("读取 Lightroom catalog 失败")?;
    let tracks = load_tracks(&req.gpx_paths).context("读取 GPX 失败")?;
    let settings = MatchSettings {
        max_gap_seconds: req.max_gap_seconds,
        camera_offset_minutes: req.camera_offset_minutes,
    };
    let matched = match_photos(&photos, &tracks, &extensions, req.include_with_gps, settings);

    let skipped_existing_gps = matched
        .iter()
        .filter(|item| item.photo.has_gps && !req.include_with_gps)
        .count();
    let missing_file_count = matched.iter().filter(|item| !item.file_exists).count();
    let matched_count = matched.iter().filter(|item| item.coord.is_some()).count();
    let candidate_count = matched
        .iter()
        .filter(|item| item.extension_selected && (req.include_with_gps || !item.photo.has_gps))
        .count();

    Ok(AnalyzeResponse {
        total_catalog_photos: photos.len(),
        candidate_count,
        matched_count,
        skipped_existing_gps,
        missing_file_count,
        track_point_count: tracks.len(),
        track_bounds: bounds_for_tracks(&tracks),
        photos: matched.into_iter().map(PhotoMatchView::from).collect(),
        track_points: downsample_tracks(&tracks, 1800),
    })
}

fn write_xmp_inner(req: &WriteRequest) -> Result<WriteResponse> {
    let analyze_req = AnalyzeRequest {
        catalog_path: req.catalog_path.clone(),
        gpx_paths: req.gpx_paths.clone(),
        extensions: req.extensions.clone(),
        max_gap_seconds: req.max_gap_seconds,
        camera_offset_minutes: req.camera_offset_minutes,
        include_with_gps: req.include_with_gps,
    };
    let analysis = analyze_inner(&analyze_req)?;
    let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let output_dir = req
        .output_dir
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&output_dir).context("创建输出目录失败")?;

    let mut items = Vec::new();
    for photo in &analysis.photos {
        if photo.status != "matched" {
            items.push(WriteItem {
                photo_path: photo.path.clone(),
                xmp_path: photo.xmp_path.clone(),
                backup_path: None,
                status: "skipped".to_string(),
                message: photo.message.clone(),
            });
            continue;
        }

        let Some(lat) = photo.lat else { continue };
        let Some(lon) = photo.lon else { continue };
        match write_sidecar(Path::new(&photo.xmp_path), lat, lon, photo.elevation, &timestamp) {
            Ok(backup_path) => items.push(WriteItem {
                photo_path: photo.path.clone(),
                xmp_path: photo.xmp_path.clone(),
                backup_path: backup_path.map(|p| p.to_string_lossy().to_string()),
                status: "written".to_string(),
                message: "XMP sidecar 已写入".to_string(),
            }),
            Err(err) => items.push(WriteItem {
                photo_path: photo.path.clone(),
                xmp_path: photo.xmp_path.clone(),
                backup_path: None,
                status: "error".to_string(),
                message: err.to_string(),
            }),
        }
    }

    let written_count = items.iter().filter(|item| item.status == "written").count();
    let skipped_count = items.len().saturating_sub(written_count);
    let manifest_path = output_dir.join(format!("geotag-run-{timestamp}.json"));
    let report_path = output_dir.join(format!("geotag-report-{timestamp}.csv"));
    fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&items).context("生成 manifest 失败")?,
    )
    .context("写入 manifest 失败")?;
    fs::write(&report_path, csv_report(&analysis.photos, &items)).context("写入 CSV 报告失败")?;

    Ok(WriteResponse {
        written_count,
        skipped_count,
        manifest_path: manifest_path.to_string_lossy().to_string(),
        report_path: report_path.to_string_lossy().to_string(),
        items,
    })
}

fn csv_report(photos: &[PhotoMatchView], writes: &[WriteItem]) -> String {
    let mut out = String::from("photo_path,capture_time,status,lat,lon,time_delta_seconds,xmp_path,write_status,message\n");
    for photo in photos {
        let write = writes.iter().find(|item| item.photo_path == photo.path);
        out.push_str(&format!(
            "\"{}\",\"{}\",{},{},{},{},\"{}\",{},\"{}\"\n",
            photo.path.replace('"', "\"\""),
            photo.capture_time,
            photo.status,
            photo.lat.map(|v| v.to_string()).unwrap_or_default(),
            photo.lon.map(|v| v.to_string()).unwrap_or_default(),
            photo.time_delta_seconds.map(|v| v.to_string()).unwrap_or_default(),
            photo.xmp_path.replace('"', "\"\""),
            write.map(|w| w.status.as_str()).unwrap_or(""),
            photo.message.replace('"', "\"\""),
        ));
    }
    out
}

fn normalize_extensions(input: &[String]) -> HashSet<String> {
    input
        .iter()
        .flat_map(|item| item.split(','))
        .map(|item| item.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|item| !item.is_empty())
        .collect()
}

fn bounds_for_tracks(tracks: &[gpx::TrackPoint]) -> Option<Bounds> {
    let first = tracks.first()?;
    let mut bounds = Bounds {
        min_lat: first.lat,
        max_lat: first.lat,
        min_lon: first.lon,
        max_lon: first.lon,
    };
    for point in tracks {
        bounds.min_lat = bounds.min_lat.min(point.lat);
        bounds.max_lat = bounds.max_lat.max(point.lat);
        bounds.min_lon = bounds.min_lon.min(point.lon);
        bounds.max_lon = bounds.max_lon.max(point.lon);
    }
    Some(bounds)
}

fn downsample_tracks(tracks: &[gpx::TrackPoint], max_points: usize) -> Vec<TrackPointView> {
    if tracks.len() <= max_points {
        return tracks.iter().map(TrackPointView::from).collect();
    }
    let step = (tracks.len() as f64 / max_points as f64).ceil() as usize;
    tracks
        .iter()
        .step_by(step)
        .map(TrackPointView::from)
        .collect()
}

fn format_error(err: anyhow::Error) -> String {
    format!("{err:#}")
}

impl From<matcher::PhotoMatch> for PhotoMatchView {
    fn from(item: matcher::PhotoMatch) -> Self {
        let xmp_path = sidecar_path(&item.photo.path);
        let xmp_exists = xmp_path.exists();
        let (lat, lon, elevation, time_delta_seconds) = item
            .coord
            .map(|coord| (Some(coord.lat), Some(coord.lon), coord.elevation, Some(coord.time_delta_seconds)))
            .unwrap_or((None, None, None, None));
        PhotoMatchView {
            id: item.photo.id,
            path: item.photo.path.to_string_lossy().to_string(),
            base_name: item.photo.base_name,
            extension: item.photo.extension,
            capture_time: item.photo.capture_time.to_string(),
            has_gps: item.photo.has_gps,
            file_exists: item.file_exists,
            xmp_path: xmp_path.to_string_lossy().to_string(),
            xmp_exists,
            status: item.status,
            lat,
            lon,
            elevation,
            time_delta_seconds,
            message: item.message,
        }
    }
}

impl From<&gpx::TrackPoint> for TrackPointView {
    fn from(point: &gpx::TrackPoint) -> Self {
        Self {
            lat: point.lat,
            lon: point.lon,
        }
    }
}

fn sidecar_path(photo_path: &Path) -> PathBuf {
    photo_path.with_extension("xmp")
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![analyze, write_xmp])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
