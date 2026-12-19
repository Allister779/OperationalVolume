// Narrow bridge between the sandboxed renderer and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ovc', {
  setTheme: (source) => ipcRenderer.invoke('theme:set', source),
  appInfo: () => ipcRenderer.invoke('app:info'),
  saveFile: (opts) => ipcRenderer.invoke('file:save', opts),
  openFile: (opts) => ipcRenderer.invoke('file:open', opts),
  terrainProfile: (wkt, steps) => ipcRenderer.invoke('terrain:profile', { wkt, steps }),
  terrainPoint: (lat, lon) => ipcRenderer.invoke('terrain:point', { lat, lon }),
  captureRect: (rect) => ipcRenderer.invoke('map:capture', rect),
  reportPdf: (html, defaultName) => ipcRenderer.invoke('report:pdf', { html, defaultName }),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, cmd) => fn(cmd)),
});
