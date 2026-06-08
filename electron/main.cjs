const { app, BrowserWindow, ipcMain, Menu, dialog } = require("electron");
const fs = require("fs");
const path = require("path");
const initSqlJs = require("sql.js");

const isDev = process.env.ELECTRON_DEV === "1";
let SQL;

async function createWindow() {
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 680,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (isDev) {
    await win.loadURL("http://127.0.0.1:1420");
  } else {
    await win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

app.whenReady().then(async () => {
  SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, "..", "node_modules", "sql.js", "dist", file)
  });
  registerHandlers();
  await createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", async () => {
  if (BrowserWindow.getAllWindows().length === 0) await createWindow();
});

function registerHandlers() {
  ipcMain.handle("analyze", async (_event, payload) => analyze(payload.req ?? payload));
  ipcMain.handle("write_xmp", async (_event, payload) => writeXmp(payload.req ?? payload));
  ipcMain.handle("export_lightroom_sync", async (_event, payload) => exportLightroomSync(payload.req ?? payload));
  ipcMain.handle("get_photo_preview", async (_event, photoPath) => getPhotoPreview(photoPath));
  ipcMain.handle("pick_gpx_files", async () => {
    const result = await dialog.showOpenDialog({
      title: "选择 GPX 轨迹文件",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "GPX tracks", extensions: ["gpx"] }]
    });
    return result.canceled ? [] : result.filePaths;
  });
}

function getPhotoPreview(photoPath) {
  const candidates = previewCandidates(photoPath);
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const ext = path.extname(candidate).toLowerCase();
    const mime = ext === ".png" ? "image/png" : "image/jpeg";
    const data = fs.readFileSync(candidate).toString("base64");
    return {
      path: candidate,
      dataUrl: `data:${mime};base64,${data}`
    };
  }
  return null;
}

function previewCandidates(photoPath) {
  const parsed = path.parse(photoPath);
  const dir = parsed.dir;
  const name = parsed.name;
  return [
    path.join(dir, `${name}.JPG`),
    path.join(dir, `${name}.JPEG`),
    path.join(dir, `${name}.jpg`),
    path.join(dir, `${name}.jpeg`),
    path.join(dir, `${name}.PNG`),
    path.join(dir, `${name}.png`)
  ];
}

function analyze(req) {
  const photos = loadPhotos(req.catalogPath);
  const tracks = loadTracks(req.gpxPaths || []);
  const extensions = new Set((req.extensions || []).flatMap((item) => String(item).split(",")).map((item) => item.trim().replace(/^\./, "").toLowerCase()).filter(Boolean));
  const settings = {
    maxGapSeconds: Number(req.maxGapSeconds || 300),
    cameraOffsetMinutes: Number(req.cameraOffsetMinutes || 0)
  };
  const includeWithGps = Boolean(req.includeWithGps);
  const matched = photos.map((photo) => matchPhoto(photo, tracks, extensions, includeWithGps, settings));
  const candidateCount = matched.filter((item) => item.extensionSelected && (includeWithGps || !item.hasGps)).length;
  const matchedCount = matched.filter((item) => item.status === "matched").length;
  return {
    totalCatalogPhotos: photos.length,
    candidateCount,
    matchedCount,
    skippedExistingGps: matched.filter((item) => item.status === "existing_gps").length,
    missingFileCount: matched.filter((item) => item.status === "missing_file").length,
    trackPointCount: tracks.length,
    photos: matched,
    trackPoints: downsample(tracks, 1800).map((point) => ({ lat: point.lat, lon: point.lon }))
  };
}

function writeXmp(req) {
  const analysis = analyze(req);
  const timestamp = timestampForFile();
  const outputDir = req.outputDir ? path.resolve(req.outputDir) : process.cwd();
  fs.mkdirSync(outputDir, { recursive: true });
  const items = [];
  for (const photo of analysis.photos) {
    if (photo.status !== "matched") {
      items.push({ photoPath: photo.path, xmpPath: photo.xmpPath, backupPath: null, status: "skipped", message: photo.message });
      continue;
    }
    try {
      const backupPath = writeSidecar(photo.xmpPath, photo.lat, photo.lon, photo.elevation, timestamp);
      items.push({ photoPath: photo.path, xmpPath: photo.xmpPath, backupPath, status: "written", message: "XMP sidecar 已写入" });
    } catch (error) {
      items.push({ photoPath: photo.path, xmpPath: photo.xmpPath, backupPath: null, status: "error", message: String(error.message || error) });
    }
  }
  const manifestPath = path.join(outputDir, `geotag-run-${timestamp}.json`);
  const reportPath = path.join(outputDir, `geotag-report-${timestamp}.csv`);
  fs.writeFileSync(manifestPath, JSON.stringify(items, null, 2), "utf8");
  fs.writeFileSync(reportPath, csvReport(analysis.photos, items), "utf8");
  const writtenCount = items.filter((item) => item.status === "written").length;
  return { writtenCount, skippedCount: items.length - writtenCount, manifestPath, reportPath, items };
}

function exportLightroomSync(req) {
  const analysis = analyze(req);
  const timestamp = timestampForFile();
  const outputDir = req.outputDir ? path.resolve(req.outputDir) : process.cwd();
  fs.mkdirSync(outputDir, { recursive: true });
  const syncPath = path.join(outputDir, `lightroom-gps-sync-${timestamp}.tsv`);
  const rows = analysis.photos.filter((photo) => photo.status === "matched");
  const lines = ["path\tlat\tlon\televation\ttimeDeltaSeconds\tcaptureTime"];
  for (const photo of rows) {
    lines.push([
      photo.path,
      photo.lat,
      photo.lon,
      photo.elevation ?? "",
      photo.timeDeltaSeconds ?? "",
      photo.captureTime
    ].map(tsvCell).join("\t"));
  }
  fs.writeFileSync(syncPath, `${lines.join("\n")}\n`, "utf8");
  return { syncPath, itemCount: rows.length };
}

function tsvCell(value) {
  return String(value).replaceAll("\t", " ").replaceAll("\r", " ").replaceAll("\n", " ");
}

function loadPhotos(catalogPath) {
  const data = fs.readFileSync(catalogPath);
  const db = new SQL.Database(data);
  const query = `
    select i.id_local, rf.absolutePath, fo.pathFromRoot, f.baseName, f.extension, i.captureTime, coalesce(e.hasGPS, 0)
    from Adobe_images i
    join AgLibraryFile f on i.rootFile = f.id_local
    join AgLibraryFolder fo on f.folder = fo.id_local
    join AgLibraryRootFolder rf on fo.rootFolder = rf.id_local
    left join AgHarvestedExifMetadata e on e.image = i.id_local
    where i.captureTime is not null
    order by i.captureTime
  `;
  const rows = db.exec(query)[0]?.values || [];
  db.close();
  return rows.map(([id, root, folder, baseName, extension, captureTime, hasGps]) => {
    const photoPath = `${String(root).replaceAll("\\", "/")}${String(folder).replaceAll("\\", "/")}${baseName}.${extension}`;
    return { id, path: photoPath, baseName, extension, captureTime, hasGps: hasGps === 1 };
  });
}

function loadTracks(paths) {
  const tracks = [];
  for (const gpxPath of paths) {
    const xml = fs.readFileSync(gpxPath, "utf8");
    const pointRegex = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/gi;
    let match;
    while ((match = pointRegex.exec(xml))) {
      const attrs = match[1];
      const body = match[2];
      const lat = Number((attrs.match(/\blat=["']([^"']+)["']/i) || [])[1]);
      const lon = Number((attrs.match(/\blon=["']([^"']+)["']/i) || [])[1]);
      const timeText = (body.match(/<time>([^<]+)<\/time>/i) || [])[1];
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !timeText) continue;
      const eleText = (body.match(/<ele>([^<]+)<\/ele>/i) || [])[1];
      tracks.push({ lat, lon, elevation: eleText === undefined ? null : Number(eleText), time: Date.parse(timeText) });
    }
  }
  return tracks.filter((point) => Number.isFinite(point.time)).sort((a, b) => a.time - b.time);
}

function matchPhoto(photo, tracks, extensions, includeWithGps, settings) {
  const extensionSelected = extensions.has(String(photo.extension).toLowerCase());
  const fileExists = fs.existsSync(photo.path);
  const xmpPath = replaceExtension(photo.path, ".xmp");
  const base = { ...photo, fileExists, xmpPath, xmpExists: fs.existsSync(xmpPath), lat: null, lon: null, elevation: null, timeDeltaSeconds: null, extensionSelected };
  if (!extensionSelected) return { ...base, status: "extension_skipped", message: "扩展名未选中" };
  if (photo.hasGps && !includeWithGps) return { ...base, status: "existing_gps", message: "已有 GPS，默认跳过" };
  if (!fileExists) return { ...base, status: "missing_file", message: "文件不存在" };
  if (tracks.length === 0) return { ...base, status: "no_track", message: "没有可用 GPX 轨迹点" };
  const photoTime = Date.parse(`${photo.captureTime}Z`) - settings.cameraOffsetMinutes * 60000;
  const coord = findCoord(photoTime, tracks, settings.maxGapSeconds);
  return coord ? { ...base, status: "matched", message: "已匹配", ...coord } : { ...base, status: "unmatched", message: "拍摄时间不在允许的轨迹间隔内" };
}

function findCoord(photoTime, tracks, maxGapSeconds) {
  let lo = 0;
  let hi = tracks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (tracks[mid].time <= photoTime) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return nearestEdge(photoTime, tracks[0], maxGapSeconds);
  if (lo >= tracks.length) return nearestEdge(photoTime, tracks[tracks.length - 1], maxGapSeconds);
  const before = tracks[lo - 1];
  const after = tracks[lo];
  const beforeDelta = Math.abs(photoTime - before.time) / 1000;
  const afterDelta = Math.abs(after.time - photoTime) / 1000;
  if (Math.min(beforeDelta, afterDelta) > maxGapSeconds) return null;
  const total = after.time - before.time;
  const ratio = total <= 0 ? 0 : (photoTime - before.time) / total;
  const elevation = Number.isFinite(before.elevation) && Number.isFinite(after.elevation) ? before.elevation + (after.elevation - before.elevation) * ratio : null;
  return {
    lat: before.lat + (after.lat - before.lat) * ratio,
    lon: before.lon + (after.lon - before.lon) * ratio,
    elevation,
    timeDeltaSeconds: Math.round(Math.min(beforeDelta, afterDelta))
  };
}

function nearestEdge(photoTime, point, maxGapSeconds) {
  const delta = Math.abs(photoTime - point.time) / 1000;
  if (delta > maxGapSeconds) return null;
  return { lat: point.lat, lon: point.lon, elevation: point.elevation, timeDeltaSeconds: Math.round(delta) };
}

function writeSidecar(xmpPath, lat, lon, elevation, timestamp) {
  fs.mkdirSync(path.dirname(xmpPath), { recursive: true });
  let backupPath = null;
  if (fs.existsSync(xmpPath)) {
    backupPath = `${xmpPath}.bak-${timestamp}`;
    fs.copyFileSync(xmpPath, backupPath);
  }
  const current = fs.existsSync(xmpPath) ? fs.readFileSync(xmpPath, "utf8") : emptyXmp();
  let updated = setAttr(current, "exif:GPSLatitude", formatGps(lat, true));
  updated = setAttr(updated, "exif:GPSLongitude", formatGps(lon, false));
  if (Number.isFinite(elevation)) {
    updated = setAttr(updated, "exif:GPSAltitude", Math.abs(elevation).toFixed(2));
    updated = setAttr(updated, "exif:GPSAltitudeRef", elevation < 0 ? "1" : "0");
  }
  fs.writeFileSync(xmpPath, updated, "utf8");
  return backupPath;
}

function setAttr(content, name, value) {
  const escaped = escapeXml(String(value));
  const existing = new RegExp(`${escapeRegExp(name)}="[^"]*"`);
  if (existing.test(content)) return content.replace(existing, `${name}="${escaped}"`);
  const start = content.indexOf("<rdf:Description");
  if (start < 0) return content;
  const close = content.indexOf(">", start);
  if (close < 0) return content;
  const insertAt = content.slice(0, close).endsWith("/") ? close - 1 : close;
  return `${content.slice(0, insertAt)}\n   ${name}="${escaped}"${content.slice(insertAt)}`;
}

function emptyXmp() {
  return `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
   xmlns:exif="http://ns.adobe.com/exif/1.0/">
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
}

function formatGps(value, isLatitude) {
  const hemi = isLatitude ? (value >= 0 ? "N" : "S") : value >= 0 ? "E" : "W";
  const abs = Math.abs(value);
  const deg = Math.floor(abs);
  const minutes = (abs - deg) * 60;
  return `${deg},${minutes.toFixed(6)}${hemi}`;
}

function replaceExtension(filePath, extension) {
  return filePath.replace(/\.[^./\\]+$/, extension);
}

function downsample(points, max) {
  if (points.length <= max) return points;
  const step = Math.ceil(points.length / max);
  return points.filter((_point, index) => index % step === 0);
}

function csvReport(photos, writes) {
  const lines = ["photo_path,capture_time,status,lat,lon,time_delta_seconds,xmp_path,write_status,message"];
  for (const photo of photos) {
    const write = writes.find((item) => item.photoPath === photo.path);
    lines.push([photo.path, photo.captureTime, photo.status, photo.lat ?? "", photo.lon ?? "", photo.timeDeltaSeconds ?? "", photo.xmpPath, write?.status ?? "", photo.message].map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function csvCell(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function escapeXml(value) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function timestampForFile() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
