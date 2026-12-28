const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
} = require("electron");

const TRAY_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
  <rect x="2" y="2" width="28" height="28" rx="7" fill="#09090b" stroke="#22c55e" stroke-width="2.5"/>
  <path d="M9 22V10h7.5c3 0 5 1.7 5 4.4 0 2.7-2 4.4-5 4.4H13V22H9zm4-6.4h3.2c1.1 0 1.8-.5 1.8-1.3s-.7-1.3-1.8-1.3H13v2.6z" fill="#f4f4f5"/>
  <circle cx="22.5" cy="21.5" r="2.6" fill="#22c55e"/>
</svg>`;

let mainWindow = null;
let tray = null;
let layoutMod = null;
let config = null;
let moveMode = false;
let isVisible = true;
let lockButtonHovered = false;

function getConfigPath() {
  return path.join(app.getPath("userData"), "overlay-config.json");
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), "utf8");
    return layoutMod.normalizeOverlayConfig(JSON.parse(raw));
  } catch {
    return layoutMod.normalizeOverlayConfig(layoutMod.DEFAULT_OVERLAY_CONFIG);
  }
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), "utf8");
  } catch (err) {
    console.error("[overlay] Failed to save config:", err);
  }
}

function sendStateUpdate() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("overlay:state", {
    config,
    moveMode,
    visible: isVisible,
  });
}

function getTargetWorkArea() {
  const display =
    config && config.x !== null && config.y !== null
      ? screen.getDisplayNearestPoint({ x: config.x, y: config.y })
      : screen.getPrimaryDisplay();
  return display.workArea;
}

function applyOpacity(value) {
  config.opacity = layoutMod.clampOpacity(value);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setOpacity(config.opacity);
  }
  saveConfig();
  rebuildTrayMenu();
  sendStateUpdate();
}

function syncIgnoreMouseEvents() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const shouldIgnore = Boolean(config.locked) && !lockButtonHovered;
  mainWindow.setIgnoreMouseEvents(shouldIgnore, { forward: true });
}

function applyLocked(locked) {
  config.locked = Boolean(locked);
  if (config.locked) {
    moveMode = false;
  } else {
    lockButtonHovered = false;
  }
  syncIgnoreMouseEvents();
  saveConfig();
  rebuildTrayMenu();
  sendStateUpdate();
}

function applyMoveMode(next) {
  moveMode = Boolean(next);
  if (moveMode && config.locked) {
    config.locked = false;
    lockButtonHovered = false;
    syncIgnoreMouseEvents();
    saveConfig();
  }
  rebuildTrayMenu();
  sendStateUpdate();
}

function resetToLeftCenter() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [, height] = mainWindow.getSize();
  const workArea = screen.getPrimaryDisplay().workArea;
  const bounds = layoutMod.computeLeftCenterBounds(workArea, {
    width: layoutMod.DEFAULT_OVERLAY_WIDTH,
    height,
  });
  mainWindow.setPosition(bounds.x, bounds.y);
  config.x = bounds.x;
  config.y = bounds.y;
  saveConfig();
  sendStateUpdate();
}

function toggleVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (isVisible) {
    lockButtonHovered = false;
    syncIgnoreMouseEvents();
    mainWindow.hide();
    isVisible = false;
  } else {
    mainWindow.showInactive();
    mainWindow.setAlwaysOnTop(true, "screen-saver");
    isVisible = true;
  }
  rebuildTrayMenu();
  sendStateUpdate();
}

async function callControlEndpoint(endpoint, method = "POST") {
  const url = `${config.controlUrl}${endpoint}`;
  try {
    const res = await fetch(url, { method });
    const data = await res.json();
    return { ok: res.ok, data };
  } catch (err) {
    return { ok: false, error: err?.message || "Connection failed" };
  }
}

async function triggerHotkeyPauseToggle() {
  const statusRes = await callControlEndpoint("/status", "GET");
  if (!statusRes.ok || !statusRes.data) return;
  const endpoint = statusRes.data.manualPaused ? "/resume" : "/pause";
  await callControlEndpoint(endpoint, "POST");
}

async function triggerHotkeyUdpToggle() {
  const statusRes = await callControlEndpoint("/status", "GET");
  if (!statusRes.ok || !statusRes.data) return;
  const endpoint = statusRes.data.listening ? "/stop" : "/start";
  await callControlEndpoint(endpoint, "POST");
}

function rebuildTrayMenu() {
  if (!tray) return;
  const template = [
    { label: "Pit Wall Coach Overlay (F1 / ACC / WRC)", enabled: false },
    { type: "separator" },
    {
      label: isVisible ? "Hide Overlay (Ctrl+Shift+O)" : "Show Overlay (Ctrl+Shift+O)",
      click: toggleVisibility,
    },
    {
      label: config.locked
        ? "Unlock Controls (Ctrl+Shift+L)"
        : "Lock Click-Through (Ctrl+Shift+L)",
      click: () => applyLocked(!config.locked),
    },
    {
      label: moveMode ? "Done Moving (Ctrl+Shift+M)" : "Move Overlay (Ctrl+Shift+M)",
      click: () => applyMoveMode(!moveMode),
    },
    {
      label: "Reset Position (Left Center)",
      click: resetToLeftCenter,
    },
    { type: "separator" },
    {
      label: "Opacity",
      submenu: [0.4, 0.5, 0.7, 0.85, 1.0].map((val) => ({
        label: `${Math.round(val * 100)}%${val === 0.7 ? " (Default)" : ""}`,
        type: "radio",
        checked: Math.abs(config.opacity - val) < 0.03,
        click: () => applyOpacity(val),
      })),
    },
    {
      label: "Units",
      submenu: [
        {
          label: "Imperial (°F / lbs / gal / mph)",
          type: "radio",
          checked: config.units === "imperial",
          click: () => {
            config.units = "imperial";
            saveConfig();
            sendStateUpdate();
          },
        },
        {
          label: "Metric (°C / kg / L / km/h)",
          type: "radio",
          checked: config.units === "metric",
          click: () => {
            config.units = "metric";
            saveConfig();
            sendStateUpdate();
          },
        },
      ],
    },
    { type: "separator" },
    {
      label: "Start / Stop UDP (Ctrl+Shift+R)",
      click: () => void triggerHotkeyUdpToggle(),
    },
    {
      label: "Pause / Resume Recording (Ctrl+Shift+P)",
      click: () => void triggerHotkeyPauseToggle(),
    },
    { type: "separator" },
    {
      label: "Quit Overlay",
      click: () => app.quit(),
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const workArea = getTargetWorkArea();
  const initialSize = {
    width: layoutMod.DEFAULT_OVERLAY_WIDTH,
    height: layoutMod.DEFAULT_OVERLAY_HEIGHT,
  };
  const leftCenter = layoutMod.computeLeftCenterBounds(workArea, initialSize);
  const startPos =
    config.x !== null && config.y !== null
      ? layoutMod.clampWindowPosition({ x: config.x, y: config.y }, workArea, initialSize)
      : { x: leftCenter.x, y: leftCenter.y };

  mainWindow = new BrowserWindow({
    x: startPos.x,
    y: startPos.y,
    width: initialSize.width,
    height: initialSize.height,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: true,
    alwaysOnTop: true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setAlwaysOnTop(true, "screen-saver");
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setOpacity(config.opacity);
  mainWindow.setIgnoreMouseEvents(config.locked, { forward: true });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));

  mainWindow.on("moved", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const [x, y] = mainWindow.getPosition();
    config.x = x;
    config.y = y;
    saveConfig();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function createTray() {
  const icon = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(TRAY_ICON_SVG).toString("base64")}`
  );
  tray = new Tray(icon);
  tray.setToolTip("Pit Wall Coach Overlay (F1 / ACC / WRC)");
  tray.on("click", toggleVisibility);
  rebuildTrayMenu();
}

function registerShortcuts() {
  globalShortcut.register("CommandOrControl+Shift+O", toggleVisibility);
  globalShortcut.register("CommandOrControl+Shift+L", () => applyLocked(!config.locked));
  globalShortcut.register("CommandOrControl+Shift+M", () => applyMoveMode(!moveMode));
  globalShortcut.register("CommandOrControl+Shift+P", () => void triggerHotkeyPauseToggle());
  globalShortcut.register("CommandOrControl+Shift+R", () => void triggerHotkeyUdpToggle());
}

function registerIpc() {
  ipcMain.handle("overlay:get-state", () => ({
    config,
    moveMode,
    visible: isVisible,
  }));

  ipcMain.handle("overlay:set-opacity", (_ev, value) => {
    applyOpacity(value);
    return { config, moveMode, visible: isVisible };
  });

  ipcMain.handle("overlay:set-units", (_ev, units) => {
    config.units = units === "metric" ? "metric" : "imperial";
    saveConfig();
    rebuildTrayMenu();
    sendStateUpdate();
    return { config, moveMode, visible: isVisible };
  });

  ipcMain.handle("overlay:set-locked", (_ev, locked) => {
    applyLocked(locked);
    return { config, moveMode, visible: isVisible };
  });

  ipcMain.handle("overlay:set-lock-btn-hover", (_ev, hovered) => {
    const next = Boolean(hovered);
    if (next === lockButtonHovered) return;
    lockButtonHovered = next;
    syncIgnoreMouseEvents();
  });

  ipcMain.handle("overlay:set-move-mode", (_ev, next) => {
    applyMoveMode(next);
    return { config, moveMode, visible: isVisible };
  });

  ipcMain.handle("overlay:move-by", (_ev, delta) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const dx = Math.round(Number(delta?.dx ?? 0));
    const dy = Math.round(Number(delta?.dy ?? 0));
    if (!dx && !dy) return;
    const [curX, curY] = mainWindow.getPosition();
    const [width, height] = mainWindow.getSize();
    const nextPos = { x: curX + dx, y: curY + dy };
    const workArea = screen.getDisplayNearestPoint(nextPos).workArea;
    const clamped = layoutMod.clampWindowPosition(nextPos, workArea, { width, height });
    mainWindow.setPosition(clamped.x, clamped.y);
    config.x = clamped.x;
    config.y = clamped.y;
    saveConfig();
  });

  ipcMain.handle("overlay:reset-position", () => {
    resetToLeftCenter();
    return { config, moveMode, visible: isVisible };
  });

  ipcMain.handle("overlay:resize-height", (_ev, requestedHeight) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const [x, y] = mainWindow.getPosition();
    const [w] = mainWindow.getSize();
    const workArea = screen.getDisplayNearestPoint({ x, y }).workArea;
    const maxH = Math.max(600, Math.min(workArea.height, 1400));
    const h = Math.max(560, Math.min(maxH, Math.round(Number(requestedHeight) || layoutMod.DEFAULT_OVERLAY_HEIGHT)));
    mainWindow.setSize(w, h);
    const clamped = layoutMod.clampWindowPosition({ x, y }, workArea, { width: w, height: h });
    mainWindow.setPosition(clamped.x, clamped.y);
    if (isVisible) {
      mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
    }
  });

  ipcMain.handle("overlay:control-action", async (_ev, action) => {
    const allowed = new Set(["/start", "/stop", "/pause", "/resume", "/status", "/live"]);
    if (!allowed.has(action)) return { ok: false, error: "Invalid action" };
    const method = action === "/status" || action === "/live" ? "GET" : "POST";
    return callControlEndpoint(action, method);
  });

  ipcMain.handle("overlay:quit", () => {
    app.quit();
  });
}

app.whenReady().then(async () => {
  layoutMod = await import(pathToFileURL(path.join(__dirname, "lib", "overlayLayout.mjs")).href);
  config = loadConfig();
  registerIpc();
  createWindow();
  createTray();
  registerShortcuts();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  app.quit();
});
