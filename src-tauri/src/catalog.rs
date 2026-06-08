use anyhow::Result;
use chrono::NaiveDateTime;
use rusqlite::{params, Connection, OpenFlags};
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct CatalogPhoto {
    pub id: i64,
    pub path: PathBuf,
    pub base_name: String,
    pub extension: String,
    pub capture_time: NaiveDateTime,
    pub has_gps: bool,
}

pub fn load_photos(catalog_path: &str) -> Result<Vec<CatalogPhoto>> {
    let conn = Connection::open_with_flags(
        catalog_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )?;
    let mut stmt = conn.prepare(
        r#"
        select
            i.id_local,
            rf.absolutePath,
            fo.pathFromRoot,
            f.baseName,
            f.extension,
            i.captureTime,
            coalesce(e.hasGPS, 0)
        from Adobe_images i
        join AgLibraryFile f on i.rootFile = f.id_local
        join AgLibraryFolder fo on f.folder = fo.id_local
        join AgLibraryRootFolder rf on fo.rootFolder = rf.id_local
        left join AgHarvestedExifMetadata e on e.image = i.id_local
        where i.captureTime is not null
        order by i.captureTime
        "#,
    )?;

    let rows = stmt.query_map(params![], |row| {
        let id: i64 = row.get(0)?;
        let root: String = row.get(1)?;
        let folder: String = row.get(2)?;
        let base_name: String = row.get(3)?;
        let extension: String = row.get(4)?;
        let capture_time: String = row.get(5)?;
        let has_gps: i64 = row.get(6)?;
        Ok((id, root, folder, base_name, extension, capture_time, has_gps))
    })?;

    let mut photos = Vec::new();
    for row in rows {
        let (id, root, folder, base_name, extension, capture_time, has_gps) = row?;
        let Some(capture_time) = parse_lightroom_time(&capture_time) else {
            continue;
        };
        let path = PathBuf::from(format!(
            "{}{}{}.{}",
            root.replace('\\', "/"),
            folder.replace('\\', "/"),
            base_name,
            extension
        ));
        photos.push(CatalogPhoto {
            id,
            path,
            base_name,
            extension,
            capture_time,
            has_gps: has_gps == 1,
        });
    }

    Ok(photos)
}

fn parse_lightroom_time(value: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f")
        .or_else(|_| NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S"))
        .ok()
}
