# Lightroom GPX Geotagger

本地照片定位工作台。当前可用版本走 Electron；Tauri 代码保留在 `src-tauri/`，但这台机器缺 MSVC linker，GNU/Tauri 最终链接也很慢，暂时不作为默认入口。

## 启动

首次使用先安装依赖：

```powershell
npm install
```

启动应用：

```powershell
npm run electron:start
```

开发模式：

```powershell
npm run electron:dev
```

## 当前功能

- 读取 Lightroom Classic catalog：默认路径 `E:\Lightroom\catalog\Lightroom Catalog.lrcat`
- 通过系统文件选择器添加一个或多个 GPX
- 默认筛选 `arw,nef,cr3,raf,rw2`
- 按拍摄时间和 GPX trackpoint 插值匹配 GPS
- 使用 Leaflet 真实地图预览 GPX 轨迹和匹配照片点，支持拖动、缩放和选中定位
- 选中照片时查找同名 JPEG/PNG 预览
- 写入 RAW 同名 `.xmp` sidecar
- 写入前备份已有 XMP：`*.xmp.bak-YYYYMMDD-HHMMSS`
- 生成 JSON manifest 和 CSV 报告
- 导出 Lightroom 同步 TSV，并通过 `lightroom-gps-sync.lrplugin` 写回 Lightroom catalog

## 使用建议

优先使用 `导出 LR 同步` + Lightroom 插件写回 catalog。`写入 XMP` 只作为可选路径使用，因为外部修改 XMP 可能触发 Lightroom 的元数据冲突提示。

时间偏移单位是分钟。相机时间如果是北京时间、GPX 是 UTC，填 `480`。

## 同步到 Lightroom catalog

推荐优先用这个流程，而不是让 Lightroom 从 XMP 读入元数据：

1. Lightroom Classic: `File > Plug-in Manager...`
2. `Add` 这个文件夹：`lightroom-gps-sync.lrplugin`
3. 在本工具中先 `预览匹配`
4. 点击 `导出 LR 同步`
5. Lightroom Classic: `Library > Plug-in Extras > Import GPS Sync TSV...`
6. 选择导出的 `lightroom-gps-sync-*.tsv`

插件只写 catalog 中的 GPS 字段，不会从 XMP 导入其它 develop 设置。
