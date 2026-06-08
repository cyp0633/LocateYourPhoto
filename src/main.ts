import { invoke } from "@tauri-apps/api/core";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./styles.css";

declare global {
  interface Window {
    lrGeo?: {
      invoke: <T>(command: string, payload: unknown) => Promise<T>;
      pickGpxFiles?: () => Promise<string[]>;
      getPhotoPreview?: (photoPath: string) => Promise<PhotoPreview | null>;
    };
  }
}

type TrackPoint = { lat: number; lon: number };
type Photo = {
  id: number;
  path: string;
  baseName: string;
  extension: string;
  captureTime: string;
  hasGps: boolean;
  fileExists: boolean;
  xmpPath: string;
  xmpExists: boolean;
  status: string;
  lat: number | null;
  lon: number | null;
  elevation: number | null;
  timeDeltaSeconds: number | null;
  message: string;
};
type AnalyzeResponse = {
  totalCatalogPhotos: number;
  candidateCount: number;
  matchedCount: number;
  skippedExistingGps: number;
  missingFileCount: number;
  trackPointCount: number;
  photos: Photo[];
  trackPoints: TrackPoint[];
};
type WriteResponse = {
  writtenCount: number;
  skippedCount: number;
  manifestPath: string;
  reportPath: string;
};
type LightroomSyncResponse = {
  syncPath: string;
  itemCount: number;
};
type PhotoPreview = {
  path: string;
  dataUrl: string;
};

const DEFAULT_CATALOG = "E:\\Lightroom\\catalog\\Lightroom Catalog.lrcat";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("app root not found");

let analysis: AnalyzeResponse | null = null;
let selectedId: number | null = null;
let busy = false;
let lastMessage = "";
let showOnlyActionable = true;
let gpxPaths: string[] = [];
let map: L.Map | null = null;
let trackLayer: L.Polyline | null = null;
let markerLayer: L.LayerGroup | null = null;
let selectedMarker: L.CircleMarker | null = null;
let previewForPath: string | null = null;
let preview: PhotoPreview | null = null;

app.innerHTML = `
  <main class="shell">
    <section class="toolbar">
      <div class="field catalog">
        <label>Catalog</label>
        <input id="catalogPath" value="${DEFAULT_CATALOG}" />
      </div>
      <div class="field gpx">
        <label>GPX 轨迹</label>
        <div class="gpxPicker">
          <button id="pickGpxBtn" type="button" class="secondary">添加 GPX</button>
          <button id="pasteGpxBtn" type="button" class="ghost">粘贴路径</button>
          <button id="clearGpxBtn" type="button" class="ghost">清空</button>
        </div>
        <div id="gpxList" class="gpxList"></div>
      </div>
      <div class="field small">
        <label>扩展名</label>
        <input id="extensions" value="arw,nef,cr3,raf,rw2" />
      </div>
      <div class="field tiny">
        <label>时区偏移</label>
        <input id="offset" type="number" value="480" />
      </div>
      <div class="field tiny">
        <label>最大间隔</label>
        <input id="maxGap" type="number" value="300" />
      </div>
      <label class="check">
        <input id="includeGps" type="checkbox" />
        覆盖已有 GPS
      </label>
      <button id="analyzeBtn">预览匹配</button>
      <button id="exportSyncBtn" class="secondary" disabled>导出 LR 同步</button>
      <button id="writeBtn" class="danger" disabled>写入 XMP</button>
    </section>

    <section class="stats">
      <div><strong id="catalogCount">0</strong><span>catalog 照片</span></div>
      <div><strong id="candidateCount">0</strong><span>候选</span></div>
      <div><strong id="matchedCount">0</strong><span>可写入</span></div>
      <div><strong id="trackCount">0</strong><span>轨迹点</span></div>
      <label class="check compact">
        <input id="actionableOnly" type="checkbox" checked />
        只看相关项
      </label>
      <p id="statusText"></p>
    </section>

    <section class="workbench">
      <aside class="listPane">
        <div class="listHeader">
          <span>照片</span>
          <span id="visibleCount">0</span>
        </div>
        <div id="photoList" class="photoList"></div>
      </aside>
      <section class="mapPane">
        <div id="map" class="map"></div>
      </section>
      <aside class="detailPane">
        <h2>检查</h2>
        <div id="details" class="details empty">选择一张照片查看匹配详情。</div>
      </aside>
    </section>
  </main>
`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

$<HTMLButtonElement>("analyzeBtn").addEventListener("click", () => runAnalyze());
$<HTMLButtonElement>("exportSyncBtn").addEventListener("click", () => exportLightroomSync());
$<HTMLButtonElement>("writeBtn").addEventListener("click", () => runWrite());
$<HTMLButtonElement>("pickGpxBtn").addEventListener("click", () => pickGpxFiles());
$<HTMLButtonElement>("pasteGpxBtn").addEventListener("click", () => pasteGpxPaths());
$<HTMLButtonElement>("clearGpxBtn").addEventListener("click", () => {
  gpxPaths = [];
  renderGpxList();
});
$<HTMLInputElement>("actionableOnly").addEventListener("change", (event) => {
  showOnlyActionable = (event.target as HTMLInputElement).checked;
  render();
});

async function runAnalyze() {
  setBusy(true, "正在读取 catalog 和 GPX...");
  try {
    analysis = await invokeCommand<AnalyzeResponse>("analyze", { req: collectRequest() });
    selectedId = analysis.photos.find((photo) => photo.status === "matched")?.id ?? analysis.photos[0]?.id ?? null;
    lastMessage = "预览完成。请检查列表和地图，确认后再写入 XMP。";
  } catch (error) {
    lastMessage = String(error);
  } finally {
    setBusy(false);
    render();
  }
}

async function runWrite() {
  if (!analysis || analysis.matchedCount === 0) return;
  const ok = window.confirm(`将写入 ${analysis.matchedCount} 个 XMP sidecar。请确认 Lightroom 已关闭或没有在自动写入元数据。`);
  if (!ok) return;

  setBusy(true, "正在写入 XMP sidecar...");
  try {
    const result = await invokeCommand<WriteResponse>("write_xmp", { req: collectRequest() });
    lastMessage = `写入完成：${result.writtenCount} 个，跳过 ${result.skippedCount} 个。报告：${result.reportPath}`;
    await runAnalyze();
  } catch (error) {
    lastMessage = String(error);
  } finally {
    setBusy(false);
    render();
  }
}

async function exportLightroomSync() {
  if (!analysis || analysis.matchedCount === 0) return;
  setBusy(true, "正在导出 Lightroom 同步文件...");
  try {
    const result = await invokeCommand<LightroomSyncResponse>("export_lightroom_sync", { req: collectRequest() });
    lastMessage = `已导出 ${result.itemCount} 条 GPS 同步记录：${result.syncPath}`;
  } catch (error) {
    lastMessage = String(error);
  } finally {
    setBusy(false);
    render();
  }
}

function collectRequest() {
  return {
    catalogPath: $<HTMLInputElement>("catalogPath").value.trim(),
    gpxPaths,
    extensions: $<HTMLInputElement>("extensions").value.split(",").map((item) => item.trim()),
    maxGapSeconds: Number($<HTMLInputElement>("maxGap").value || "300"),
    cameraOffsetMinutes: Number($<HTMLInputElement>("offset").value || "0"),
    includeWithGps: $<HTMLInputElement>("includeGps").checked,
    outputDir: "."
  };
}

function invokeCommand<T>(command: string, payload: unknown): Promise<T> {
  if (window.lrGeo) {
    return window.lrGeo.invoke<T>(command, payload);
  }
  return invoke<T>(command, payload as Record<string, unknown>);
}

async function pickGpxFiles() {
  setBusy(true, "正在选择 GPX 文件...");
  try {
    const picked = await window.lrGeo?.pickGpxFiles?.();
  if (picked?.length) {
      addGpxPaths(picked);
      lastMessage = `已添加 ${picked.length} 个 GPX 文件。`;
    } else {
      lastMessage = "未添加 GPX 文件。";
    }
  } catch (error) {
    lastMessage = String(error);
  } finally {
    setBusy(false);
    renderGpxList();
  }
}

function pasteGpxPaths() {
  const text = window.prompt("粘贴 GPX 路径，每行一个：");
  if (!text) return;
  const paths = text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  addGpxPaths(paths);
  lastMessage = `已添加 ${paths.length} 个 GPX 路径。`;
  renderGpxList();
  render();
}

function addGpxPaths(paths: string[]) {
  const seen = new Set(gpxPaths.map((item) => item.toLowerCase()));
  for (const path of paths) {
    if (!seen.has(path.toLowerCase())) {
      gpxPaths.push(path);
      seen.add(path.toLowerCase());
    }
  }
}

function renderGpxList() {
  const list = $("gpxList");
  if (gpxPaths.length === 0) {
    list.innerHTML = `<div class="gpxEmpty">尚未添加 GPX</div>`;
    return;
  }
  list.innerHTML = gpxPaths
    .map((path, index) => {
      const name = path.split(/[\\/]/).pop() || path;
      return `
        <div class="gpxItem">
          <div>
            <span class="gpxName">${escapeHtml(name)}</span>
            <span class="gpxPath">${escapeHtml(path)}</span>
          </div>
          <button class="iconButton" title="移除" data-index="${index}">×</button>
        </div>
      `;
    })
    .join("");
  list.querySelectorAll<HTMLButtonElement>(".iconButton").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.index);
      gpxPaths.splice(index, 1);
      renderGpxList();
    });
  });
}

function setBusy(nextBusy: boolean, message = "") {
  busy = nextBusy;
  if (message) lastMessage = message;
  $<HTMLButtonElement>("analyzeBtn").disabled = busy;
  $<HTMLButtonElement>("exportSyncBtn").disabled = busy || !analysis || analysis.matchedCount === 0;
  $<HTMLButtonElement>("writeBtn").disabled = busy || !analysis || analysis.matchedCount === 0;
  $("statusText").textContent = lastMessage;
}

function render() {
  const data = analysis;
  $("catalogCount").textContent = String(data?.totalCatalogPhotos ?? 0);
  $("candidateCount").textContent = String(data?.candidateCount ?? 0);
  $("matchedCount").textContent = String(data?.matchedCount ?? 0);
  $("trackCount").textContent = String(data?.trackPointCount ?? 0);
  $("statusText").textContent = lastMessage;
  $<HTMLButtonElement>("exportSyncBtn").disabled = busy || !data || data.matchedCount === 0;
  $<HTMLButtonElement>("writeBtn").disabled = busy || !data || data.matchedCount === 0;

  renderList();
  renderMap();
  renderDetails();
  renderGpxList();
  loadSelectedPreview();
}

function visiblePhotos(): Photo[] {
  if (!analysis) return [];
  if (!showOnlyActionable) return analysis.photos;
  return analysis.photos.filter((photo) =>
    ["matched", "unmatched", "missing_file", "existing_gps"].includes(photo.status)
  );
}

function renderList() {
  const list = $("photoList");
  const photos = visiblePhotos();
  $("visibleCount").textContent = String(photos.length);
  list.innerHTML = photos
    .map((photo) => {
      const selected = photo.id === selectedId ? " selected" : "";
      return `
        <button class="photoRow${selected}" data-id="${photo.id}">
          <span class="name">${escapeHtml(photo.baseName)}.${escapeHtml(photo.extension)}</span>
          <span class="meta">${escapeHtml(photo.captureTime)} · ${labelFor(photo.status)}</span>
          <span class="delta">${photo.timeDeltaSeconds === null ? "" : `${photo.timeDeltaSeconds}s`}</span>
        </button>
      `;
    })
    .join("");
  list.querySelectorAll<HTMLButtonElement>(".photoRow").forEach((button) => {
    button.addEventListener("click", () => {
      selectedId = Number(button.dataset.id);
      render();
    });
  });
}

function renderMap() {
  if (!analysis || analysis.trackPoints.length === 0) {
    ensureMap();
    markerLayer?.clearLayers();
    if (trackLayer) {
      trackLayer.remove();
      trackLayer = null;
    }
    return;
  }

  ensureMap();
  if (!map || !markerLayer) return;

  const matched = analysis.photos.filter((photo) => photo.lat !== null && photo.lon !== null);
  const trackLatLngs = analysis.trackPoints.map((point) => L.latLng(point.lat, point.lon));
  if (trackLayer) trackLayer.remove();
  trackLayer = L.polyline(trackLatLngs, {
    color: "#236c84",
    weight: 4,
    opacity: 0.85
  }).addTo(map);

  markerLayer.clearLayers();
  selectedMarker = null;
  for (const photo of matched) {
    const selected = photo.id === selectedId;
    const marker = L.circleMarker([photo.lat!, photo.lon!], markerStyle(selected));
    marker.bindTooltip(`${photo.baseName}.${photo.extension}<br>${photo.timeDeltaSeconds ?? ""}s`, {
      direction: "top",
      opacity: 0.9
    });
    marker.on("click", () => {
      selectedId = photo.id;
      render();
    });
    marker.addTo(markerLayer);
    if (selected) selectedMarker = marker;
  }

  const selected = matched.find((photo) => photo.id === selectedId);
  if (selected) {
    map.panTo([selected.lat!, selected.lon!], { animate: true });
  } else {
    const bounds = L.latLngBounds(trackLatLngs);
    matched.forEach((photo) => bounds.extend([photo.lat!, photo.lon!]));
    map.fitBounds(bounds.pad(0.08));
  }
}

function renderDetails() {
  if (!analysis || selectedId === null) {
    $("details").innerHTML = "选择一张照片查看匹配详情。";
    return;
  }
  const photo = analysis.photos.find((item) => item.id === selectedId);
  if (!photo) {
    $("details").innerHTML = "没有选中的照片。";
    return;
  }
  const previewHtml = preview && previewForPath === photo.path
    ? `<figure class="preview"><img src="${preview.dataUrl}" alt="同名 JPEG 预览" /><figcaption>${escapeHtml(preview.path)}</figcaption></figure>`
    : `<div class="previewEmpty">${previewForPath === photo.path ? "未找到同名 JPEG 预览。" : "正在检查同名 JPEG..."}</div>`;
  $("details").innerHTML = `
    ${previewHtml}
    <dl>
      <dt>文件</dt><dd>${escapeHtml(photo.path)}</dd>
      <dt>拍摄时间</dt><dd>${escapeHtml(photo.captureTime)}</dd>
      <dt>状态</dt><dd>${labelFor(photo.status)} · ${escapeHtml(photo.message)}</dd>
      <dt>坐标</dt><dd>${photo.lat === null ? "无" : `${photo.lat.toFixed(7)}, ${photo.lon!.toFixed(7)}`}</dd>
      <dt>时间差</dt><dd>${photo.timeDeltaSeconds === null ? "无" : `${photo.timeDeltaSeconds} 秒`}</dd>
      <dt>XMP</dt><dd>${escapeHtml(photo.xmpPath)}${photo.xmpExists ? "（已有，将备份）" : "（将创建）"}</dd>
      <dt>原 GPS</dt><dd>${photo.hasGps ? "已有" : "无"}</dd>
      <dt>文件存在</dt><dd>${photo.fileExists ? "是" : "否"}</dd>
    </dl>
  `;
}

function ensureMap() {
  if (map) return;
  map = L.map("map", {
    zoomControl: true,
    preferCanvas: true
  }).setView([30, 105], 4);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
}

function markerStyle(selected: boolean): L.CircleMarkerOptions {
  return {
    radius: selected ? 8 : 5,
    color: selected ? "#202225" : "#ffffff",
    weight: selected ? 2 : 1.5,
    fillColor: selected ? "#d52032" : "#b75a2a",
    fillOpacity: 0.95
  };
}

async function loadSelectedPreview() {
  if (!analysis || selectedId === null) return;
  const photo = analysis.photos.find((item) => item.id === selectedId);
  if (!photo || previewForPath === photo.path) return;
  previewForPath = photo.path;
  preview = null;
  renderDetails();
  try {
    preview = (await window.lrGeo?.getPhotoPreview?.(photo.path)) ?? null;
  } catch {
    preview = null;
  }
  if (previewForPath === photo.path) renderDetails();
}

function labelFor(status: string) {
  const labels: Record<string, string> = {
    matched: "已匹配",
    unmatched: "未匹配",
    existing_gps: "已有 GPS",
    missing_file: "文件缺失",
    extension_skipped: "扩展名跳过",
    no_track: "无轨迹"
  };
  return labels[status] ?? status;
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

render();
