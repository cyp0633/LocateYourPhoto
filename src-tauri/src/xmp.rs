use anyhow::{Context, Result};
use std::fs;
use std::path::{Path, PathBuf};

pub fn write_sidecar(
    xmp_path: &Path,
    lat: f64,
    lon: f64,
    elevation: Option<f64>,
    timestamp: &str,
) -> Result<Option<PathBuf>> {
    if let Some(parent) = xmp_path.parent() {
        fs::create_dir_all(parent).context("创建 XMP 目录失败")?;
    }

    let backup = if xmp_path.exists() {
        let backup_path = xmp_path.with_extension(format!("xmp.bak-{timestamp}"));
        fs::copy(xmp_path, &backup_path).context("备份已有 XMP 失败")?;
        Some(backup_path)
    } else {
        None
    };

    let content = if xmp_path.exists() {
        fs::read_to_string(xmp_path).context("读取已有 XMP 失败")?
    } else {
        empty_xmp()
    };
    let updated = update_xmp(&content, lat, lon, elevation);
    fs::write(xmp_path, updated).context("写入 XMP 失败")?;
    Ok(backup)
}

fn update_xmp(content: &str, lat: f64, lon: f64, elevation: Option<f64>) -> String {
    let mut updated = set_attr(content, "exif:GPSLatitude", &format_gps(lat, true));
    updated = set_attr(&updated, "exif:GPSLongitude", &format_gps(lon, false));
    if let Some(elevation) = elevation {
        updated = set_attr(&updated, "exif:GPSAltitude", &format!("{:.2}", elevation.abs()));
        updated = set_attr(
            &updated,
            "exif:GPSAltitudeRef",
            if elevation < 0.0 { "1" } else { "0" },
        );
    }
    updated
}

fn set_attr(content: &str, name: &str, value: &str) -> String {
    let escaped = escape_xml(value);
    if let Some(start) = content.find(&format!("{name}=\"")) {
        let value_start = start + name.len() + 2;
        if let Some(value_end) = content[value_start..].find('"') {
            let mut out = String::with_capacity(content.len() + escaped.len());
            out.push_str(&content[..value_start]);
            out.push_str(&escaped);
            out.push_str(&content[value_start + value_end..]);
            return out;
        }
    }

    if let Some(desc_start) = content.find("<rdf:Description") {
        if let Some(close) = content[desc_start..].find('>') {
            let close_at = desc_start + close;
            let insert_at = if content[..close_at].ends_with('/') {
                close_at.saturating_sub(1)
            } else {
                close_at
            };
            let mut out = String::with_capacity(content.len() + name.len() + escaped.len() + 8);
            out.push_str(&content[..insert_at]);
            out.push_str(&format!("\n   {name}=\"{escaped}\""));
            out.push_str(&content[insert_at..]);
            return out;
        }
    }

    content.to_string()
}

fn format_gps(value: f64, is_latitude: bool) -> String {
    let hemi = match (is_latitude, value >= 0.0) {
        (true, true) => "N",
        (true, false) => "S",
        (false, true) => "E",
        (false, false) => "W",
    };
    let abs = value.abs();
    let deg = abs.floor();
    let minutes = (abs - deg) * 60.0;
    format!("{:.0},{:.6}{hemi}", deg, minutes)
}

fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn empty_xmp() -> String {
    r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
   xmlns:exif="http://ns.adobe.com/exif/1.0/">
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
"#
    .to_string()
}
