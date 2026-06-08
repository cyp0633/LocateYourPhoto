# LocateYourPhoto

Vibe coded without human code review, using Electron. But it works.

For some reason the Map tab in my Lightroom Classic installation doesn't work properly, so this is basically a workaround. Compared to the previous Qt variant, it now couples tighter with Lightroom Classic catalog, rather than requiring exported photos for the most reliable results. It now supports **writing XMP sidecar metadata**, so you can add the geolocations before editing in Lightroom (via Read Metadata From File). Don't worry if you've made some modifications; it also supports writing to an intermediate file format. By **importing with Lightroom plug-in**, your existing changes can safely be preserved! Also it now supports adding a bunch of GPX trace files to process the whole trip in one go. The processed photos will be shown on the map along the trace.

![Main window](./image.jpg)
