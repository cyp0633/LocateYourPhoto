use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs;

#[derive(Debug, Clone)]
pub struct TrackPoint {
    pub lat: f64,
    pub lon: f64,
    pub elevation: Option<f64>,
    pub time: DateTime<Utc>,
}

pub fn load_tracks(paths: &[String]) -> Result<Vec<TrackPoint>> {
    let mut points = Vec::new();
    for path in paths {
        let content = fs::read_to_string(path).with_context(|| format!("读取 GPX 失败: {path}"))?;
        points.extend(parse_gpx(&content).with_context(|| format!("解析 GPX 失败: {path}"))?);
    }
    points.sort_by_key(|point| point.time);
    Ok(points)
}

fn parse_gpx(content: &str) -> Result<Vec<TrackPoint>> {
    let mut reader = Reader::from_str(content);
    reader.config_mut().trim_text(true);
    let mut points = Vec::new();
    let mut current: Option<TrackPointDraft> = None;
    let mut current_tag: Option<Vec<u8>> = None;

    loop {
        match reader.read_event()? {
            Event::Start(e) if e.name().as_ref() == b"trkpt" => {
                let mut lat = None;
                let mut lon = None;
                for attr in e.attributes().flatten() {
                    if attr.key.as_ref() == b"lat" {
                        lat = std::str::from_utf8(&attr.value)?.parse::<f64>().ok();
                    }
                    if attr.key.as_ref() == b"lon" {
                        lon = std::str::from_utf8(&attr.value)?.parse::<f64>().ok();
                    }
                }
                current = Some(TrackPointDraft {
                    lat,
                    lon,
                    elevation: None,
                    time: None,
                });
            }
            Event::Start(e) if current.is_some() => {
                current_tag = Some(e.name().as_ref().to_vec());
            }
            Event::Text(e) if current.is_some() => {
                let Some(tag) = &current_tag else { continue };
                let text = e.unescape()?.to_string();
                let Some(draft) = &mut current else { continue };
                if tag.as_slice() == b"ele" {
                    draft.elevation = text.parse::<f64>().ok();
                } else if tag.as_slice() == b"time" {
                    draft.time = DateTime::parse_from_rfc3339(&text)
                        .map(|dt| dt.with_timezone(&Utc))
                        .ok();
                }
            }
            Event::End(e) if e.name().as_ref() == b"trkpt" => {
                if let Some(draft) = current.take() {
                    if let (Some(lat), Some(lon), Some(time)) = (draft.lat, draft.lon, draft.time) {
                        points.push(TrackPoint {
                            lat,
                            lon,
                            elevation: draft.elevation,
                            time,
                        });
                    }
                }
                current_tag = None;
            }
            Event::End(_) => {
                current_tag = None;
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(points)
}

#[derive(Debug)]
struct TrackPointDraft {
    lat: Option<f64>,
    lon: Option<f64>,
    elevation: Option<f64>,
    time: Option<DateTime<Utc>>,
}
