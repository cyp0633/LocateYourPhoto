const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("lrGeo", {
  invoke: (command, payload) => ipcRenderer.invoke(command, payload),
  pickGpxFiles: () => ipcRenderer.invoke("pick_gpx_files"),
  getPhotoPreview: (photoPath) => ipcRenderer.invoke("get_photo_preview", photoPath)
});
