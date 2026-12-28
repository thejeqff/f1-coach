const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("overlayApi", {
  isElectron: true,
  getState: () => ipcRenderer.invoke("overlay:get-state"),
  setOpacity: (value) => ipcRenderer.invoke("overlay:set-opacity", value),
  setUnits: (units) => ipcRenderer.invoke("overlay:set-units", units),
  setLocked: (locked) => ipcRenderer.invoke("overlay:set-locked", locked),
  setLockButtonHovered: (hovered) => ipcRenderer.invoke("overlay:set-lock-btn-hover", hovered),
  setMoveMode: (next) => ipcRenderer.invoke("overlay:set-move-mode", next),
  moveBy: (dx, dy) => ipcRenderer.invoke("overlay:move-by", { dx, dy }),
  resetPosition: () => ipcRenderer.invoke("overlay:reset-position"),
  resizeHeight: (height) => ipcRenderer.invoke("overlay:resize-height", height),
  controlAction: (action) => ipcRenderer.invoke("overlay:control-action", action),
  quit: () => ipcRenderer.invoke("overlay:quit"),
  onStateChange: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on("overlay:state", handler);
    return () => ipcRenderer.removeListener("overlay:state", handler);
  },
});
