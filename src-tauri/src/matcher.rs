use crate::catalog::CatalogPhoto;
use crate::gpx::TrackPoint;
use chrono::{DateTime, Duration, Utc};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy)]
pub struct MatchSettings {
    pub max_gap_seconds: i64,
    pub camera_offset_minutes: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct MatchCoord {
    pub lat: f64,
    pub lon: f64,
    pub elevation: Option<f64>,
    pub time_delta_seconds: i64,
}

#[derive(Debug, Clone)]
pub struct PhotoMatch {
    pub photo: CatalogPhoto,
    pub extension_selected: bool,
    pub file_exists: bool,
    pub coord: Option<MatchCoord>,
    pub status: String,
    pub message: String,
}

pub fn match_photos(
    photos: &[CatalogPhoto],
    tracks: &[TrackPoint],
    extensions: &HashSet<String>,
    include_with_gps: bool,
    settings: MatchSettings,
) -> Vec<PhotoMatch> {
    photos
        .iter()
        .map(|photo| {
            let extension_selected = extensions.contains(&photo.extension.to_ascii_lowercase());
            let file_exists = photo.path.exists();
            if !extension_selected {
                return skipped(photo, extension_selected, file_exists, "extension_skipped", "扩展名未选中");
            }
            if photo.has_gps && !include_with_gps {
                return skipped(photo, extension_selected, file_exists, "existing_gps", "已有 GPS，默认跳过");
            }
            if !file_exists {
                return skipped(photo, extension_selected, file_exists, "missing_file", "文件不存在");
            }
            if tracks.is_empty() {
                return skipped(photo, extension_selected, file_exists, "no_track", "没有可用 GPX 轨迹点");
            }

            let photo_time = DateTime::<Utc>::from_naive_utc_and_offset(
                photo.capture_time - Duration::minutes(settings.camera_offset_minutes),
                Utc,
            );
            match find_coord(photo_time, tracks, settings.max_gap_seconds) {
                Some(coord) => PhotoMatch {
                    photo: photo.clone(),
                    extension_selected,
                    file_exists,
                    coord: Some(coord),
                    status: "matched".to_string(),
                    message: "已匹配".to_string(),
                },
                None => skipped(photo, extension_selected, file_exists, "unmatched", "拍摄时间不在允许的轨迹间隔内"),
            }
        })
        .collect()
}

fn skipped(
    photo: &CatalogPhoto,
    extension_selected: bool,
    file_exists: bool,
    status: &str,
    message: &str,
) -> PhotoMatch {
    PhotoMatch {
        photo: photo.clone(),
        extension_selected,
        file_exists,
        coord: None,
        status: status.to_string(),
        message: message.to_string(),
    }
}

fn find_coord(photo_time: DateTime<Utc>, tracks: &[TrackPoint], max_gap_seconds: i64) -> Option<MatchCoord> {
    let idx = tracks.partition_point(|point| point.time <= photo_time);
    if idx == 0 {
        return nearest_edge(photo_time, &tracks[0], max_gap_seconds);
    }
    if idx >= tracks.len() {
        return nearest_edge(photo_time, tracks.last()?, max_gap_seconds);
    }

    let before = &tracks[idx - 1];
    let after = &tracks[idx];
    let before_delta = (photo_time - before.time).num_seconds().abs();
    let after_delta = (after.time - photo_time).num_seconds().abs();
    if before_delta.min(after_delta) > max_gap_seconds {
        return None;
    }

    let total = (after.time - before.time).num_milliseconds() as f64;
    if total <= 0.0 {
        return Some(MatchCoord {
            lat: before.lat,
            lon: before.lon,
            elevation: before.elevation,
            time_delta_seconds: before_delta,
        });
    }

    let elapsed = (photo_time - before.time).num_milliseconds() as f64;
    let ratio = elapsed / total;
    let elevation = match (before.elevation, after.elevation) {
        (Some(a), Some(b)) => Some(a + (b - a) * ratio),
        _ => None,
    };

    Some(MatchCoord {
        lat: before.lat + (after.lat - before.lat) * ratio,
        lon: before.lon + (after.lon - before.lon) * ratio,
        elevation,
        time_delta_seconds: before_delta.min(after_delta),
    })
}

fn nearest_edge(photo_time: DateTime<Utc>, point: &TrackPoint, max_gap_seconds: i64) -> Option<MatchCoord> {
    let delta = (photo_time - point.time).num_seconds().abs();
    if delta > max_gap_seconds {
        return None;
    }
    Some(MatchCoord {
        lat: point.lat,
        lon: point.lon,
        elevation: point.elevation,
        time_delta_seconds: delta,
    })
}
