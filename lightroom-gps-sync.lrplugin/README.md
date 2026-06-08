# Lightroom GPS Sync Plugin

安装：

1. Lightroom Classic: `File > Plug-in Manager...`
2. `Add`
3. 选择这个文件夹：`lightroom-gps-sync.lrplugin`

使用：

1. 在独立界面里先 `预览匹配`
2. 点击 `导出 LR 同步`
3. Lightroom Classic: `Library > Plug-in Extras > Import GPS Sync TSV...`
4. 选择导出的 `lightroom-gps-sync-*.tsv`

这个插件只写 Lightroom catalog 里的 `gps` 和 `gpsAltitude`，不会从 XMP 导入其它设置，也不会覆盖 develop edit。
