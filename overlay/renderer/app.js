import {
  DAMAGE_COLORS,
  classifyAccDamage,
  classifyAccPressure,
  classifyAccTyreTemp,
  classifyBrakeTemp,
  classifyDamage,
  classifyTyreTemp,
  classifyWear,
  formatCountdownMs,
  formatDistance,
  formatFuelLaps,
  formatFuelMass,
  formatFuelVolume,
  formatSpeed,
  formatStageClock,
  formatTemp,
  getActiveAccDamageItems,
  getActiveDamageItems,
  getCompoundColor,
  getWearColor,
} from "../lib/telemetryFormat.mjs";

const api = window.overlayApi || null;
const DEFAULT_CONTROL_URL = "http://127.0.0.1:20778";
const LS_KEY = "pwc-overlay-browser-prefs";

const WEATHER_SVGS = {
  clear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>`,
  cloud: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"></path></svg>`,
  rain: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 16H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"></path><path d="M8 19v2M12 19v2M16 19v2"></path></svg>`,
};

const ICON_PLAY = `<polygon points="6 4 20 12 6 20 6 4"></polygon>`;
const ICON_STOP = `<rect x="6" y="6" width="12" height="12" rx="1.5"></rect>`;
const ICON_PAUSE = `<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>`;
const ICON_LOCK = `<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>`;
const ICON_UNLOCK = `<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 9.9-1"></path>`;

const el = (id) => document.getElementById(id);

let overlayState = {
  config: loadBrowserPrefs(),
  moveMode: false,
  visible: true,
};
let settingsOpen = false;
let controlStatus = null;
let liveTelemetry = null;
let currentRenderedSim = "f1";
let eventSource = null;
let reconnectTimer = null;
let actionBusy = false;

function loadBrowserPrefs() {
  let queryControlUrl = null;
  try {
    const params = new URLSearchParams(window.location.search);
    const candidate = params.get("controlUrl");
    if (candidate && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(candidate)) {
      queryControlUrl = candidate;
    }
  } catch {
    // ignore
  }
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return {
      opacity: typeof raw.opacity === "number" ? raw.opacity : 0.7,
      units: raw.units === "metric" ? "metric" : "imperial",
      locked: false,
      controlUrl: queryControlUrl || DEFAULT_CONTROL_URL,
    };
  } catch {
    return {
      opacity: 0.7,
      units: "imperial",
      locked: false,
      controlUrl: queryControlUrl || DEFAULT_CONTROL_URL,
    };
  }
}

function saveBrowserPrefs() {
  if (api) return;
  try {
    localStorage.setItem(
      LS_KEY,
      JSON.stringify({
        opacity: overlayState.config.opacity,
        units: overlayState.config.units,
      })
    );
  } catch {
    // ignore storage errors
  }
}

function getControlUrl() {
  return overlayState.config?.controlUrl || DEFAULT_CONTROL_URL;
}

async function runControlAction(path) {
  if (actionBusy) return;
  actionBusy = true;
  renderStatusAndControls();
  try {
    if (api) {
      const res = await api.controlAction(path);
      if (res?.ok && res.data) {
        controlStatus = res.data;
      }
    } else {
      const method = path === "/status" || path === "/live" ? "GET" : "POST";
      const res = await fetch(`${getControlUrl()}${path}`, { method });
      if (res.ok) {
        controlStatus = await res.json();
      }
    }
  } catch {
    controlStatus = null;
  } finally {
    actionBusy = false;
    renderStatusAndControls();
  }
}

function syncWindowHeight() {
  if (!api) return;
  requestAnimationFrame(() => {
    const shell = el("overlay-shell");
    if (!shell) return;
    const h = Math.ceil(Math.max(shell.scrollHeight, shell.getBoundingClientRect().height) + 6);
    api.resizeHeight(h);
  });
}

function applySimLayout(sim) {
  const normalized = sim === "acc" || sim === "ea_wrc" ? sim : "f1";
  const isWrc = normalized === "ea_wrc";
  const isAcc = normalized === "acc";

  const shell = el("overlay-shell");
  if (shell) shell.dataset.sim = normalized;

  for (const node of document.querySelectorAll(".circuit-only")) {
    node.classList.toggle("hidden", isWrc);
  }
  for (const node of document.querySelectorAll(".wrc-only")) {
    node.classList.toggle("hidden", !isWrc);
  }

  el("f1-damage-svg")?.classList.toggle("hidden", isAcc);
  el("gt-damage-svg")?.classList.toggle("hidden", !isAcc);
  el("acc-electronics")?.classList.toggle("hidden", !isAcc);

  if (normalized !== currentRenderedSim) {
    currentRenderedSim = normalized;
    syncWindowHeight();
  }
}

function applyUiConfig() {
  const { opacity, units, locked } = overlayState.config;
  const pct = Math.round(opacity * 100);
  el("opacity-slider").value = String(pct);
  el("opacity-value").textContent = `${pct}%`;

  // In Electron main process setOpacity handles true window alpha.
  // In browser preview fallback, apply CSS opacity on the shell directly.
  if (!api) {
    el("overlay-shell").style.opacity = String(opacity);
  }

  el("unit-imperial").classList.toggle("active", units === "imperial");
  el("unit-metric").classList.toggle("active", units === "metric");

  const lockBtn = el("btn-lock");
  lockBtn.classList.toggle("locked-state", locked);
  el("icon-lock").innerHTML = locked ? ICON_LOCK : ICON_UNLOCK;
  lockBtn.title = locked
    ? "Unlock Controls (Ctrl+Shift+L)"
    : "Lock Click-Through (Ctrl+Shift+L)";

  const moveBtn = el("btn-move");
  moveBtn.classList.toggle("active", overlayState.moveMode);
  el("overlay-shell").classList.toggle("move-active", overlayState.moveMode);
  el("move-banner").classList.toggle("hidden", !overlayState.moveMode);

  el("settings-drawer").classList.toggle("hidden", !settingsOpen);
  syncWindowHeight();
}

function renderStatusAndControls() {
  const dot = el("status-dot");
  const label = el("status-label");
  const meta = el("session-meta");
  const btnUdp = el("btn-udp");
  const iconUdp = el("icon-udp");
  const labelUdp = el("label-udp");
  const btnPause = el("btn-pause");
  const iconPause = el("icon-pause");
  const labelPause = el("label-pause");

  const isListening = Boolean(controlStatus?.listening);
  const isManualPaused = Boolean(controlStatus?.manualPaused);
  const isRecording = Boolean(controlStatus?.recording);
  const sim = liveTelemetry?.sim || "f1";

  dot.className = "status-dot";
  if (!controlStatus) {
    dot.classList.add("offline");
    label.textContent = "OFFLINE";
    meta.textContent = "Helper :20778 offline";
  } else if (!isListening) {
    dot.classList.add("standby");
    label.textContent = "STANDBY";
    meta.textContent = `Ready (:${controlStatus.udpPort})`;
  } else if (isManualPaused) {
    dot.classList.add("paused");
    label.textContent = "REC PAUSED";
  } else if (liveTelemetry?.connected) {
    dot.classList.add("live");
    if (sim === "acc") {
      label.textContent = "LIVE ACC";
    } else if (sim === "ea_wrc") {
      label.textContent = "LIVE WRC";
    } else {
      label.textContent = `LIVE F1 ${(liveTelemetry.packetFormat || 2025) % 100}`;
    }
  } else if (isRecording) {
    dot.classList.add("paused");
    label.textContent = "WAITING";
  } else {
    dot.classList.add("standby");
    label.textContent = `UDP :${controlStatus.udpPort}`;
  }

  if (controlStatus && isListening && liveTelemetry?.session) {
    const s = liveTelemetry.session;
    const track = s.trackName || controlStatus.track || "Waiting";
    if (sim === "ea_wrc") {
      meta.textContent = track;
    } else if (sim === "acc") {
      const parts = [track];
      if (s.currentLap > 0) {
        parts.push(s.totalLaps > 1 ? `L${s.currentLap}/${s.totalLaps}` : `L${s.currentLap}`);
      }
      const clock = formatCountdownMs(s.sessionTimeLeftMs);
      if (clock) parts.push(clock);
      meta.textContent = parts.join(" · ");
    } else {
      const lapText =
        s.currentLap > 0
          ? s.totalLaps > 1
            ? `L${s.currentLap}/${s.totalLaps}`
            : `L${s.currentLap}`
          : "";
      meta.textContent = lapText ? `${track} · ${lapText}` : track;
    }
  } else if (controlStatus && isListening && !liveTelemetry?.session) {
    meta.textContent = "Waiting for F1 · ACC · WRC";
  }

  btnUdp.disabled = actionBusy || !controlStatus;
  btnUdp.classList.toggle("recording", isListening && !isManualPaused);
  iconUdp.innerHTML = isListening ? ICON_STOP : ICON_PLAY;
  labelUdp.textContent = isListening ? "Stop" : "Start";

  btnPause.disabled = actionBusy || !controlStatus || !isListening;
  btnPause.classList.toggle("paused-state", isManualPaused);
  iconPause.innerHTML = isManualPaused ? ICON_PLAY : ICON_PAUSE;
  labelPause.textContent = isManualPaused ? "Resume" : "Pause";
}

function renderDamageChips(items) {
  const summaryEl = el("dmg-summary");
  const listEl = el("damage-list");

  if (items.length === 0) {
    summaryEl.textContent = "ALL NOMINAL";
    summaryEl.className = "dmg-summary nominal";
    listEl.innerHTML = `<div class="damage-empty">No damage reported</div>`;
  } else {
    const worst = items[0].level;
    summaryEl.textContent = `${items.length} ISSUE${items.length > 1 ? "S" : ""}`;
    summaryEl.className = `dmg-summary ${worst}`;
    listEl.innerHTML = items
      .slice(0, 6)
      .map(
        (item) =>
          `<div class="damage-chip ${item.level}"><span>${item.label}</span><span class="mono">${item.valueText}</span></div>`
      )
      .join("");
  }
}

function renderWeatherStrip(d, units, { showGrip = false } = {}) {
  const weatherCode = d?.track?.weatherCode ?? 0;
  const weatherEl = el("weather-icon");
  weatherEl.classList.remove("rain", "cloud");
  if (weatherCode >= 3) {
    weatherEl.innerHTML = WEATHER_SVGS.rain;
    weatherEl.classList.add("rain");
  } else if (weatherCode >= 1) {
    weatherEl.innerHTML = WEATHER_SVGS.cloud;
    weatherEl.classList.add("cloud");
  } else {
    weatherEl.innerHTML = WEATHER_SVGS.clear;
  }
  el("weather-label").textContent = d?.track?.weatherLabel ?? "Waiting";
  el("track-temp").textContent = d ? formatTemp(d.track.trackTempC, units) : units === "metric" ? "--°C" : "--°F";
  el("air-temp").textContent = d ? formatTemp(d.track.airTempC, units) : units === "metric" ? "--°C" : "--°F";

  const gripEl = el("grip-badge");
  const gripLabel = showGrip ? d?.track?.gripLabel : null;
  if (gripLabel) {
    gripEl.textContent = gripLabel.toUpperCase();
    gripEl.classList.toggle("wet", /damp|wet|flood/i.test(gripLabel));
    gripEl.classList.remove("hidden");
  } else {
    gripEl.classList.add("hidden");
  }

  const forecastEl = el("rain-forecast");
  const rain10 = showGrip ? d?.track?.rainIn10Label : null;
  if (rain10) {
    forecastEl.textContent = `10m: ${rain10}`;
    forecastEl.classList.remove("hidden");
  } else {
    forecastEl.classList.add("hidden");
  }

  const scBadge = el("sc-badge");
  const scStatus = d?.session?.safetyCarStatus ?? 0;
  const flagLabel = showGrip ? d?.session?.flagLabel : null;
  if (scStatus > 0) {
    scBadge.textContent = d.session.safetyCarLabel.toUpperCase();
    scBadge.classList.remove("hidden");
  } else if (flagLabel) {
    scBadge.textContent = flagLabel;
    scBadge.classList.remove("hidden");
  } else {
    scBadge.classList.add("hidden");
  }
}

function renderF1Telemetry(d, units) {
  renderWeatherStrip(d, units, { showGrip: false });

  el("tires-card-title").textContent = "TIRES";
  const compCode = d?.tires?.compoundCode ?? "?";
  const compColor = getCompoundColor(compCode);
  const compBadge = el("compound-badge");
  compBadge.textContent = compCode;
  compBadge.style.borderColor = compColor;
  compBadge.style.color = compColor;
  el("compound-label").textContent = d?.tires?.compoundLabel ?? "—";
  el("tyre-age").textContent = `L${d?.tires?.ageLaps ?? 0}`;

  const isWet = Boolean(d?.tires?.isWet);
  const tempPlaceholder = units === "metric" ? "--°C" : "--°F";
  for (let i = 0; i < 4; i++) {
    el(`row1-label-${i}`).textContent = "SURF";
    el(`row2-label-${i}`).textContent = "CARC";
    el(`wear-track-${i}`).classList.remove("hidden");

    const wear = d?.tires?.wearPct?.[i];
    const wearValEl = el(`wear-val-${i}`);
    const wearBarEl = el(`wear-bar-${i}`);
    const tyreCellEl = document.querySelector(`.tyre-cell[data-wheel="${i}"]`);
    const wearClass = classifyWear(wear, { sim: "f1" });
    const wearColor = getWearColor(wear, { sim: "f1" });
    wearValEl.textContent = wear !== undefined ? `${Math.round(wear)}%` : "--%";
    wearValEl.className = `wear-val mono ${wearClass}`;
    wearValEl.style.color = wear !== undefined ? wearColor : "";

    const lifeRemaining = wear !== undefined ? Math.max(0, Math.min(100, 100 - wear)) : 0;
    wearBarEl.style.width = `${lifeRemaining}%`;
    wearBarEl.style.backgroundColor = wearColor;
    if (tyreCellEl) {
      tyreCellEl.style.borderColor =
        wear !== undefined ? `${wearColor}66` : "rgba(255, 255, 255, 0.12)";
    }

    const surfC = d?.tires?.surfaceTempC?.[i];
    const carcC = d?.tires?.carcassTempC?.[i];
    const surfEl = el(`surf-${i}`);
    const carcEl = el(`carc-${i}`);

    surfEl.textContent = surfC !== undefined ? formatTemp(surfC, units) : tempPlaceholder;
    surfEl.className = `t-val mono ${classifyTyreTemp(surfC, { isWet, kind: "surface" })}`;

    carcEl.textContent = carcC !== undefined ? formatTemp(carcC, units) : tempPlaceholder;
    carcEl.className = `t-val mono ${classifyTyreTemp(carcC, { isWet, kind: "carcass" })}`;

    const blister = d?.tires?.blisterPct?.[i] ?? 0;
    const blisterEl = el(`blister-${i}`);
    if (blister > 0) {
      blisterEl.textContent = `BLISTER ${blister}%`;
      blisterEl.classList.remove("hidden");
    } else {
      blisterEl.classList.add("hidden");
    }
  }

  // Fuel (mass)
  const inTank = d?.fuel?.inTankKg;
  const capacity = d?.fuel?.capacityKg || 110;
  el("fuel-mass").textContent = d ? formatFuelMass(inTank, units) : units === "metric" ? "-- kg" : "-- lbs";
  const pct = d && Number.isFinite(inTank) ? Math.max(0, Math.min(100, (inTank / capacity) * 100)) : 0;
  el("fuel-bar-fill").style.width = `${pct}%`;

  const lapsInfo = formatFuelLaps(d?.fuel?.remainingLaps, d?.fuel?.raceDeltaLaps);
  el("fuel-laps").textContent = lapsInfo.primary;
  const deltaEl = el("fuel-delta");
  if (lapsInfo.deltaLabel) {
    deltaEl.textContent = lapsInfo.deltaLabel;
    deltaEl.className = `fuel-delta mono ${lapsInfo.deltaLevel}`;
    deltaEl.classList.remove("hidden");
  } else {
    deltaEl.classList.add("hidden");
  }

  // F1 Car Body Damage SVG markers (excludes engine/PU/gearbox)
  const dmg = d?.damage;
  const setPart = (id, pctVal, fault = false) => {
    const node = el(id);
    if (!node) return;
    const level = classifyDamage(pctVal, fault);
    node.setAttribute("fill", DAMAGE_COLORS[level] || DAMAGE_COLORS.ok);
  };
  const setWheel = (id, wheelDmgPct) => {
    const node = el(id);
    if (!node) return;
    node.setAttribute("fill", getWearColor(wheelDmgPct, { sim: "f1" }));
  };

  setPart("dmg-fl-wing", dmg?.flWing ?? 0);
  setPart("dmg-fr-wing", dmg?.frWing ?? 0);
  setPart("dmg-rear-wing", dmg?.rearWing ?? 0, Boolean(dmg?.drsFault));
  setPart("dmg-floor", dmg?.floor ?? 0);
  setPart("dmg-diffuser", dmg?.diffuser ?? 0);
  setPart("dmg-sidepod-l", dmg?.sidepod ?? 0);
  setPart("dmg-sidepod-r", dmg?.sidepod ?? 0);
  setWheel("dmg-wheel-fl", Math.max(dmg?.tyres?.[0] ?? 0, dmg?.brakes?.[0] ?? 0));
  setWheel("dmg-wheel-fr", Math.max(dmg?.tyres?.[1] ?? 0, dmg?.brakes?.[1] ?? 0));
  setWheel("dmg-wheel-rl", Math.max(dmg?.tyres?.[2] ?? 0, dmg?.brakes?.[2] ?? 0));
  setWheel("dmg-wheel-rr", Math.max(dmg?.tyres?.[3] ?? 0, dmg?.brakes?.[3] ?? 0));

  renderDamageChips(getActiveDamageItems(dmg));
}

function renderAccTelemetry(d, units) {
  renderWeatherStrip(d, units, { showGrip: true });

  el("tires-card-title").textContent = "GT3 TIRES · PSI";
  const compCode = d?.tires?.compoundCode ?? "D";
  const compColor = getCompoundColor(compCode);
  const compBadge = el("compound-badge");
  compBadge.textContent = compCode;
  compBadge.style.borderColor = compColor;
  compBadge.style.color = compColor;
  el("compound-label").textContent = d?.tires?.compoundLabel ?? "Slick";
  el("tyre-age").textContent =
    d?.tires?.tyreSet !== null && d?.tires?.tyreSet !== undefined ? `SET ${d.tires.tyreSet}` : "GT3";

  const isWet = Boolean(d?.tires?.isWet);
  const tempPlaceholder = units === "metric" ? "--°C" : "--°F";
  const psiBorderColors = {
    cold: "#38bdf866",
    optimal: "#22c55e66",
    warm: "#eab30866",
    hot: "#ef444466",
    muted: "rgba(255, 255, 255, 0.12)",
  };

  for (let i = 0; i < 4; i++) {
    el(`row1-label-${i}`).textContent = "CORE";
    el(`row2-label-${i}`).textContent = "BRK";
    el(`blister-${i}`).classList.add("hidden");

    const psi = d?.tires?.pressurePsi?.[i];
    const psiClass = classifyAccPressure(psi, { isWet });
    const wearValEl = el(`wear-val-${i}`);
    wearValEl.textContent = psi && psi > 5 ? `${Number(psi).toFixed(1)} PSI` : "-- PSI";
    wearValEl.className = `wear-val mono psi-${psiClass}`;
    wearValEl.style.color = "";

    const wearTrack = el(`wear-track-${i}`);
    const wearBarEl = el(`wear-bar-${i}`);
    const hasWear = Boolean(d?.tires?.wearAvailable && d?.tires?.wearPct);
    wearTrack.classList.toggle("hidden", !hasWear);
    if (hasWear) {
      const wear = d.tires.wearPct[i];
      const wearColor = getWearColor(wear);
      wearBarEl.style.width = `${Math.max(0, Math.min(100, 100 - wear))}%`;
      wearBarEl.style.backgroundColor = wearColor;
    }

    const tyreCellEl = document.querySelector(`.tyre-cell[data-wheel="${i}"]`);
    if (tyreCellEl) {
      tyreCellEl.style.borderColor = psiBorderColors[psiClass] || psiBorderColors.muted;
    }

    const coreC = d?.tires?.carcassTempC?.[i];
    const brkC = d?.tires?.brakeTempC?.[i];
    const surfEl = el(`surf-${i}`);
    const carcEl = el(`carc-${i}`);

    surfEl.textContent = coreC !== undefined ? formatTemp(coreC, units) : tempPlaceholder;
    surfEl.className = `t-val mono ${classifyAccTyreTemp(coreC, { isWet })}`;

    carcEl.textContent = brkC !== undefined ? formatTemp(brkC, units) : tempPlaceholder;
    carcEl.className = `t-val mono ${classifyBrakeTemp(brkC, { sim: "acc" })}`;
  }

  // Fuel (volume in L / gal)
  const inTankL = d?.fuel?.inTankLiters;
  const capL = d?.fuel?.capacityLiters || 120;
  el("fuel-mass").textContent = formatFuelVolume(inTankL, units);
  const pct = Number.isFinite(inTankL) ? Math.max(0, Math.min(100, (inTankL / capL) * 100)) : 0;
  el("fuel-bar-fill").style.width = `${pct}%`;

  const lapsInfo = formatFuelLaps(d?.fuel?.remainingLaps, null);
  el("fuel-laps").textContent = lapsInfo.primary;
  const deltaEl = el("fuel-delta");
  if (d?.fuel?.fuelPerLapLiters) {
    deltaEl.textContent =
      units === "metric"
        ? `${d.fuel.fuelPerLapLiters.toFixed(1)} L/L`
        : `${(d.fuel.fuelPerLapLiters * 0.264172).toFixed(2)} g/L`;
    deltaEl.className = "fuel-delta mono good";
    deltaEl.classList.remove("hidden");
  } else {
    deltaEl.classList.add("hidden");
  }

  // Electronics strip
  const e = d?.electronics || {};
  el("elec-tc").textContent = e.tc !== null && e.tc !== undefined ? String(e.tc) : "-";
  el("elec-tc2").textContent = e.tcCut !== null && e.tcCut !== undefined ? String(e.tcCut) : "-";
  el("elec-abs").textContent = e.abs !== null && e.abs !== undefined ? String(e.abs) : "-";
  el("elec-bb").textContent =
    e.brakeBiasPct !== null && e.brakeBiasPct !== undefined ? `${e.brakeBiasPct.toFixed(1)}%` : "--%";
  el("elec-map").textContent = e.engineMap !== null && e.engineMap !== undefined ? String(e.engineMap) : "-";

  // GT3 5-Zone + Suspension Damage SVG
  const dmg = d?.damage;
  const setGtPart = (id, pts) => {
    const node = el(id);
    if (!node) return;
    const level = classifyAccDamage(pts);
    node.setAttribute("fill", DAMAGE_COLORS[level] || DAMAGE_COLORS.ok);
  };
  setGtPart("gt-dmg-front", dmg?.front ?? 0);
  setGtPart("gt-dmg-rear", dmg?.rear ?? 0);
  setGtPart("gt-dmg-left", dmg?.left ?? 0);
  setGtPart("gt-dmg-right", dmg?.right ?? 0);
  setGtPart("gt-dmg-center", dmg?.center ?? 0);
  setGtPart("gt-dmg-wheel-fl", dmg?.suspension?.[0] ?? 0);
  setGtPart("gt-dmg-wheel-fr", dmg?.suspension?.[1] ?? 0);
  setGtPart("gt-dmg-wheel-rl", dmg?.suspension?.[2] ?? 0);
  setGtPart("gt-dmg-wheel-rr", dmg?.suspension?.[3] ?? 0);

  renderDamageChips(getActiveAccDamageItems(dmg));
}

function renderWrcTelemetry(d, units) {
  const s = d?.session || {};
  const w = d?.wrc || {};

  // Stage progress
  const distM = Number(s.stageCurrentDistM ?? 0);
  const lenM = Number(s.stageLengthM ?? 0);
  const remM = Math.max(0, lenM - distM);
  const pct = Math.round(Math.max(0, Math.min(1, Number(s.stageProgress ?? 0))) * 100);
  el("wrc-stage-clock").textContent = formatStageClock(s.stageCurrentTimeS);
  el("wrc-stage-rem").textContent = lenM > 0 ? formatDistance(remM, units) : units === "metric" ? "-- km" : "-- mi";
  el("wrc-stage-covered").textContent = formatDistance(distM, units);
  el("wrc-stage-pct").textContent = `${pct}%`;
  el("wrc-progress-fill").style.width = `${pct}%`;

  // Rally cockpit & inputs
  const spd = formatSpeed(w.speedKph, units);
  el("wrc-gear").textContent = w.gear ?? "N";
  el("wrc-speed-val").textContent = spd.value;
  el("wrc-speed-unit").textContent = spd.unit;
  el("wrc-rpm-val").textContent = Number.isFinite(w.rpm) ? w.rpm.toLocaleString() : "0";
  el("wrc-shift-fill").style.width = `${Math.round(Math.max(0, Math.min(1, Number(w.shiftLightFraction ?? 0))) * 100)}%`;

  const gLat = Number(w.gLat ?? 0).toFixed(1);
  const gLon = Number(w.gLon ?? 0).toFixed(1);
  el("wrc-gforce").textContent = `${gLat}G LAT · ${gLon}G LON`;

  const setBar = (barId, valId, pctVal) => {
    const p = Math.round(Math.max(0, Math.min(100, Number(pctVal ?? 0))));
    el(barId).style.width = `${p}%`;
    el(valId).textContent = `${p}%`;
  };
  setBar("wrc-bar-thr", "wrc-val-thr", w.throttlePct);
  setBar("wrc-bar-brk", "wrc-val-brk", w.brakePct);
  setBar("wrc-bar-hb", "wrc-val-hb", w.handbrakePct);
  setBar("wrc-bar-clt", "wrc-val-clt", w.clutchPct);

  const steer = Math.max(-1, Math.min(1, Number(w.steering ?? 0)));
  el("wrc-steer-knob").style.left = `${(steer * 0.5 + 0.5) * 100}%`;
  el("wrc-val-str").textContent = `${Math.round(steer * 100)}%`;

  // 4-Corner Brakes, Slip & Suspension
  const tempPlaceholder = units === "metric" ? "--°C" : "--°F";
  for (let i = 0; i < 4; i++) {
    const brkC = w.brakeTempC?.[i];
    const brkEl = el(`wrc-brk-${i}`);
    brkEl.textContent = brkC !== undefined ? formatTemp(brkC, units) : tempPlaceholder;
    brkEl.className = `t-val mono ${classifyBrakeTemp(brkC, { sim: "ea_wrc" })}`;

    const slipKph = Number(w.wheelSlipKph?.[i] ?? 0);
    const slipEl = el(`wrc-slip-${i}`);
    if (slipKph < -8) {
      slipEl.textContent = "LOCK";
      slipEl.className = "slip-badge lock";
    } else if (slipKph > 8) {
      slipEl.textContent = "SPIN";
      slipEl.className = "slip-badge spin";
    } else {
      slipEl.textContent = "GRIP";
      slipEl.className = "slip-badge ok";
    }

    const suspMm = Number(w.hubPosMm?.[i] ?? 0);
    el(`wrc-susp-${i}`).textContent = `${suspMm >= 0 ? "+" : ""}${Math.round(suspMm)} mm`;
  }
}

function renderTelemetry() {
  const units = overlayState.config.units;
  const d = liveTelemetry;
  const sim = d?.sim || "f1";

  applySimLayout(sim);

  if (sim === "ea_wrc") {
    renderWrcTelemetry(d, units);
  } else if (sim === "acc") {
    renderAccTelemetry(d, units);
  } else {
    renderF1Telemetry(d, units);
  }
}

function connectStream() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  const url = `${getControlUrl()}/stream`;
  const es = new EventSource(url);
  eventSource = es;

  es.addEventListener("snapshot", (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      controlStatus = payload.status || null;
      liveTelemetry = payload.telemetry || null;
      renderStatusAndControls();
      renderTelemetry();
    } catch {
      // ignore malformed payloads
    }
  });

  es.addEventListener("status", (ev) => {
    try {
      controlStatus = JSON.parse(ev.data);
      renderStatusAndControls();
    } catch {
      // ignore
    }
  });

  es.addEventListener("telemetry", (ev) => {
    try {
      liveTelemetry = JSON.parse(ev.data);
      renderStatusAndControls();
      renderTelemetry();
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    es.close();
    if (eventSource === es) eventSource = null;
    controlStatus = null;
    renderStatusAndControls();
    reconnectTimer = setTimeout(connectStream, 2500);
  };
}

function bindEvents() {
  el("btn-udp").addEventListener("click", () => {
    const target = controlStatus?.listening ? "/stop" : "/start";
    void runControlAction(target);
  });

  el("btn-pause").addEventListener("click", () => {
    const target = controlStatus?.manualPaused ? "/resume" : "/pause";
    void runControlAction(target);
  });

  el("btn-move").addEventListener("click", async () => {
    const next = !overlayState.moveMode;
    if (api) {
      overlayState = await api.setMoveMode(next);
    } else {
      overlayState.moveMode = next;
    }
    applyUiConfig();
  });

  el("btn-lock").addEventListener("click", async () => {
    const next = !overlayState.config.locked;
    if (api) {
      overlayState = await api.setLocked(next);
    } else {
      overlayState.config.locked = next;
    }
    applyUiConfig();
  });

  el("btn-settings").addEventListener("click", () => {
    settingsOpen = !settingsOpen;
    el("btn-settings").classList.toggle("active", settingsOpen);
    applyUiConfig();
  });

  el("opacity-slider").addEventListener("input", async (ev) => {
    const val = Number(ev.target.value) / 100;
    overlayState.config.opacity = val;
    el("opacity-value").textContent = `${Math.round(val * 100)}%`;
    if (api) {
      await api.setOpacity(val);
    } else {
      el("overlay-shell").style.opacity = String(val);
      saveBrowserPrefs();
    }
  });

  el("unit-imperial").addEventListener("click", async () => {
    if (api) {
      overlayState = await api.setUnits("imperial");
    } else {
      overlayState.config.units = "imperial";
      saveBrowserPrefs();
    }
    applyUiConfig();
    renderTelemetry();
  });

  el("unit-metric").addEventListener("click", async () => {
    if (api) {
      overlayState = await api.setUnits("metric");
    } else {
      overlayState.config.units = "metric";
      saveBrowserPrefs();
    }
    applyUiConfig();
    renderTelemetry();
  });

  el("btn-reset-pos").addEventListener("click", async () => {
    if (api) {
      overlayState = await api.resetPosition();
      applyUiConfig();
    }
  });

  el("btn-quit").addEventListener("click", () => {
    if (api) api.quit();
  });

  // Drag anywhere when Move Mode is enabled (Electron)
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  const shell = el("overlay-shell");

  shell.addEventListener("pointerdown", (ev) => {
    if (!overlayState.moveMode || !api) return;
    if (ev.target.closest("button, input")) return;
    dragging = true;
    lastX = ev.screenX;
    lastY = ev.screenY;
    shell.setPointerCapture(ev.pointerId);
  });

  shell.addEventListener("pointermove", (ev) => {
    if (!dragging || !api) return;
    const dx = ev.screenX - lastX;
    const dy = ev.screenY - lastY;
    lastX = ev.screenX;
    lastY = ev.screenY;
    api.moveBy(dx, dy);
  });

  const endDrag = () => {
    dragging = false;
  };
  shell.addEventListener("pointerup", endDrag);
  shell.addEventListener("pointercancel", endDrag);

  // When locked (click-through), Electron forwards mousemove coordinates via
  // setIgnoreMouseEvents(true, { forward: true }). Temporarily enable clicks
  // only while the cursor is directly over the lock button so it can unlock.
  if (api?.setLockButtonHovered) {
    let lastLockHover = false;
    const setHover = (next) => {
      const hovered = Boolean(next);
      if (hovered === lastLockHover) return;
      lastLockHover = hovered;
      void api.setLockButtonHovered(hovered);
    };

    const lockBtn = el("btn-lock");
    const isPointInLockBtn = (x, y) => {
      if (!lockBtn) return false;
      const r = lockBtn.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };

    window.addEventListener(
      "mousemove",
      (ev) => {
        if (!overlayState.config.locked) {
          if (lastLockHover) setHover(false);
          return;
        }
        setHover(isPointInLockBtn(ev.clientX, ev.clientY));
      },
      { passive: true }
    );

    if (lockBtn) {
      lockBtn.addEventListener("mouseenter", () => setHover(true));
      lockBtn.addEventListener("mouseleave", () => setHover(false));
    }

    document.documentElement.addEventListener("mouseleave", () => setHover(false));
  }
}

async function init() {
  if (api) {
    overlayState = await api.getState();
    api.onStateChange((next) => {
      overlayState = next;
      applyUiConfig();
      renderTelemetry();
    });
  }
  bindEvents();
  applyUiConfig();
  renderStatusAndControls();
  renderTelemetry();
  connectStream();
}

void init();
