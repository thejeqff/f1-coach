const KG_TO_LBS = 2.20462;
const LITERS_TO_GAL = 0.2641720524;
const KPH_TO_MPH = 0.6213711922;
const METERS_TO_MILES = 1 / 1609.344;

/**
 * Convert Celsius to Fahrenheit rounded to integer for compact HUD display.
 */
export function celsiusToFahrenheit(c) {
  return Math.round((c * 9) / 5 + 32);
}

/**
 * Format temperature in Imperial (°F) or Metric (°C).
 */
export function formatTemp(tempC, units = "imperial") {
  if (tempC === null || tempC === undefined || !Number.isFinite(Number(tempC))) {
    return "--°";
  }
  const c = Number(tempC);
  return units === "metric" ? `${Math.round(c)}°C` : `${celsiusToFahrenheit(c)}°F`;
}

/**
 * Format fuel load mass in Imperial (lbs) or Metric (kg).
 */
export function formatFuelMass(kg, units = "imperial") {
  if (kg === null || kg === undefined || !Number.isFinite(Number(kg))) {
    return units === "metric" ? "-- kg" : "-- lbs";
  }
  const val = Number(kg);
  if (units === "metric") {
    return `${val.toFixed(1)} kg`;
  }
  return `${(val * KG_TO_LBS).toFixed(1)} lbs`;
}

/**
 * Format fuel load volume (ACC) in Imperial (gal) or Metric (L).
 */
export function formatFuelVolume(liters, units = "imperial") {
  if (liters === null || liters === undefined || !Number.isFinite(Number(liters))) {
    return units === "metric" ? "-- L" : "-- gal";
  }
  const val = Number(liters);
  if (units === "metric") {
    return `${val.toFixed(1)} L`;
  }
  return `${(val * LITERS_TO_GAL).toFixed(1)} gal`;
}

/**
 * Format speed in Imperial (MPH) or Metric (KM/H).
 */
export function formatSpeed(kph, units = "imperial") {
  if (kph === null || kph === undefined || !Number.isFinite(Number(kph))) {
    return { value: "--", unit: units === "metric" ? "KM/H" : "MPH" };
  }
  const val = Number(kph);
  return {
    value: String(Math.round(units === "metric" ? val : val * KPH_TO_MPH)),
    unit: units === "metric" ? "KM/H" : "MPH",
  };
}

/**
 * Format stage/track distance in Imperial (mi) or Metric (km).
 */
export function formatDistance(meters, units = "imperial") {
  if (meters === null || meters === undefined || !Number.isFinite(Number(meters))) {
    return units === "metric" ? "-- km" : "-- mi";
  }
  const m = Math.max(0, Number(meters));
  if (units === "metric") {
    return `${(m / 1000).toFixed(2)} km`;
  }
  return `${(m * METERS_TO_MILES).toFixed(2)} mi`;
}

/**
 * Format elapsed stage time (seconds) as MM:SS.d.
 */
export function formatStageClock(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds))) {
    return "00:00.0";
  }
  const s = Math.max(0, Number(seconds));
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
}

/**
 * Format countdown timer (ms) as HH:MM:SS or MM:SS (for ACC timed sessions).
 */
export function formatCountdownMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms)) || Number(ms) <= 0) {
    return null;
  }
  const totalSec = Math.floor(Number(ms) / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Format fuel laps possible (or MFD delta) cleanly for the HUD.
 */
export function formatFuelLaps(remainingLaps, raceDeltaLaps = null) {
  if (
    remainingLaps !== null &&
    remainingLaps !== undefined &&
    Number.isFinite(Number(remainingLaps))
  ) {
    const laps = Number(remainingLaps);
    const primary = `${laps.toFixed(1)}`;
    const delta =
      raceDeltaLaps !== null &&
      raceDeltaLaps !== undefined &&
      Number.isFinite(Number(raceDeltaLaps))
        ? Number(raceDeltaLaps)
        : null;
    if (delta !== null) {
      const sign = delta >= 0 ? "+" : "";
      return {
        primary,
        deltaLabel: `${sign}${delta.toFixed(2)}`,
        deltaLevel: delta < -0.25 ? "crit" : delta < 0.2 ? "warn" : "good",
      };
    }
    return {
      primary,
      deltaLabel: null,
      deltaLevel: laps < 1.5 ? "crit" : laps < 3.0 ? "warn" : "good",
    };
  }
  return { primary: "--", deltaLabel: null, deltaLevel: "muted" };
}

/**
 * Classify tyre thermal window from Celsius temperature.
 * Dry slicks run hotter than wet/intermediate compounds.
 */
export function classifyTyreTemp(tempC, { isWet = false, kind = "carcass" } = {}) {
  if (tempC === null || tempC === undefined || !Number.isFinite(Number(tempC))) {
    return "muted";
  }
  const t = Number(tempC);
  if (t <= 0) return "muted";
  if (isWet) {
    if (t < 60) return "cold";
    if (t <= 88) return "optimal";
    if (t <= 100) return "warm";
    return "hot";
  }
  if (kind === "surface") {
    if (t < 80) return "cold";
    if (t <= 104) return "optimal";
    if (t <= 114) return "warm";
    return "hot";
  }
  // Carcass / inner temperature
  if (t < 86) return "cold";
  if (t <= 104) return "optimal";
  if (t <= 111) return "warm";
  return "hot";
}

/**
 * Classify ACC GT3 hot tyre pressure (PSI).
 * Dry slick target window: 26.0–27.0 PSI (acceptable 25.5–27.3).
 * Wet tyre target window: 29.5–30.5 PSI (acceptable 29.0–30.8).
 */
export function classifyAccPressure(psi, { isWet = false } = {}) {
  if (psi === null || psi === undefined || !Number.isFinite(Number(psi))) {
    return "muted";
  }
  const p = Number(psi);
  if (p <= 5) return "muted";
  if (isWet) {
    if (p < 29.0) return "cold";
    if (p <= 30.8) return "optimal";
    if (p <= 31.8) return "warm";
    return "hot";
  }
  if (p < 25.5) return "cold";
  if (p <= 27.3) return "optimal";
  if (p <= 28.2) return "warm";
  return "hot";
}

/**
 * Classify ACC GT3 core tyre temperature (°C).
 */
export function classifyAccTyreTemp(tempC, { isWet = false } = {}) {
  if (tempC === null || tempC === undefined || !Number.isFinite(Number(tempC))) {
    return "muted";
  }
  const t = Number(tempC);
  if (t <= 0) return "muted";
  if (isWet) {
    if (t < 40) return "cold";
    if (t <= 72) return "optimal";
    if (t <= 84) return "warm";
    return "hot";
  }
  if (t < 70) return "cold";
  if (t <= 96) return "optimal";
  if (t <= 106) return "warm";
  return "hot";
}

/**
 * Classify brake disc temperature (°C) for ACC GT3 or EA Sports WRC.
 */
export function classifyBrakeTemp(tempC, { sim = "acc" } = {}) {
  if (tempC === null || tempC === undefined || !Number.isFinite(Number(tempC))) {
    return "muted";
  }
  const t = Number(tempC);
  if (t <= 0) return "muted";
  if (sim === "ea_wrc") {
    if (t < 120) return "cold";
    if (t <= 450) return "optimal";
    if (t <= 620) return "warm";
    return "hot";
  }
  // ACC GT3 steel brakes
  if (t < 200) return "cold";
  if (t <= 620) return "optimal";
  if (t <= 750) return "warm";
  return "hot";
}

function interpolateHex(hexA, hexB, t) {
  const f = Math.max(0, Math.min(1, t));
  const a = Number.parseInt(hexA.slice(1), 16);
  const b = Number.parseInt(hexB.slice(1), 16);
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  const rr = Math.round(ar + (br - ar) * f);
  const rg = Math.round(ag + (bg - ag) * f);
  const rb = Math.round(ab + (bb - ab) * f);
  return `#${((1 << 24) + (rr << 16) + (rg << 8) + rb).toString(16).slice(1)}`;
}

const F1_WEAR_COLORS = {
  green: "#22c55e",
  greenYellow: interpolateHex("#22c55e", "#eab308", 0.5),
  yellow: "#eab308",
  yellowOrange: interpolateHex("#eab308", "#f97316", 0.5),
  orange: "#f97316",
  orangeRed: interpolateHex("#f97316", "#ef4444", 0.5),
  red: "#ef4444",
};

/**
 * Color scale for F1 25 tire wear and wheel damage (0% = fresh, 100% = worn):
 * - 0–10%:  green
 * - 11–12%: green-yellow
 * - 13–20%: yellow
 * - 21–22%: yellow-orange
 * - 23–30%: orange
 * - 31–32%: orange-red
 * - >32%:   red
 */
export function getF1WearColor(wearPct) {
  if (wearPct === null || wearPct === undefined || !Number.isFinite(Number(wearPct))) {
    return "#a1a1aa";
  }
  const w = Math.max(0, Math.min(100, Number(wearPct)));
  if (w <= 10) return F1_WEAR_COLORS.green;
  if (w <= 12) return F1_WEAR_COLORS.greenYellow;
  if (w <= 20) return F1_WEAR_COLORS.yellow;
  if (w <= 22) return F1_WEAR_COLORS.yellowOrange;
  if (w <= 30) return F1_WEAR_COLORS.orange;
  if (w <= 32) return F1_WEAR_COLORS.orangeRed;
  return F1_WEAR_COLORS.red;
}

/**
 * Classify F1 25 wheel wear/damage percentage into damage chip levels.
 */
export function classifyF1WheelDamage(pct) {
  const d = Number(pct ?? 0);
  if (!Number.isFinite(d) || d <= 10) return "ok";
  if (d <= 20) return "minor";
  if (d <= 32) return "moderate";
  return "severe";
}

/**
 * Smooth green -> yellow -> orange -> red gradient color for tire wear (0% = fresh, 100% = worn).
 * Pass `{ sim: "f1" }` to use the F1 25 stepped thresholds.
 * Default (ACC):
 * - 0%–20%:  Fresh green (#22c55e)
 * - 20%–45%: Smooth blend green (#22c55e) -> yellow (#eab308)
 * - 45%–70%: Smooth blend yellow (#eab308) -> orange (#f97316) -> red (#ef4444)
 * - 70%+:    Critical red (#ef4444)
 */
export function getWearColor(wearPct, { sim } = {}) {
  if (sim === "f1") {
    return getF1WearColor(wearPct);
  }
  if (wearPct === null || wearPct === undefined || !Number.isFinite(Number(wearPct))) {
    return "#a1a1aa";
  }
  const w = Math.max(0, Math.min(100, Number(wearPct)));
  if (w <= 20) return "#22c55e";
  if (w <= 45) return interpolateHex("#22c55e", "#eab308", (w - 20) / 25);
  if (w <= 58) return interpolateHex("#eab308", "#f97316", (w - 45) / 13);
  if (w <= 70) return interpolateHex("#f97316", "#ef4444", (w - 58) / 12);
  return "#ef4444";
}

/**
 * Classify tyre wear percentage (0% = fresh, 100% = worn out).
 */
export function classifyWear(wearPct, { sim } = {}) {
  if (wearPct === null || wearPct === undefined || !Number.isFinite(Number(wearPct))) {
    return "muted";
  }
  const w = Number(wearPct);
  if (sim === "f1") {
    if (w > 32) return "crit";
    if (w > 10) return "warn";
    return "good";
  }
  if (w >= 65) return "crit";
  if (w >= 35) return "warn";
  return "good";
}

/**
 * Classify car component damage percentage into visual marker levels.
 */
export function classifyDamage(pct, fault = false) {
  if (fault) return "severe";
  const d = Number(pct ?? 0);
  if (!Number.isFinite(d) || d <= 0) return "ok";
  if (d >= 60) return "severe";
  if (d >= 25) return "moderate";
  return "minor";
}

/**
 * Classify ACC 5-zone body/aero damage points (0 = clean, <15 minor, <35 moderate, >=35 severe).
 */
export function classifyAccDamage(pts) {
  const d = Number(pts ?? 0);
  if (!Number.isFinite(d) || d <= 0.1) return "ok";
  if (d >= 35) return "severe";
  if (d >= 15) return "moderate";
  return "minor";
}

export const DAMAGE_COLORS = {
  ok: "#22c55e",
  minor: "#eab308",
  moderate: "#f97316",
  severe: "#ef4444",
};

/**
 * Extract active body/physical damage callout chips for F1 (excludes engine/PU/gearbox/ERS).
 */
export function getActiveDamageItems(damage) {
  if (!damage) return [];
  const items = [];
  const pushPct = (label, value, classifier = classifyDamage) => {
    const pct = Math.round(Number(value ?? 0));
    const level = classifier(pct);
    if (pct > 0 && level !== "ok") {
      items.push({ label, valueText: `${pct}%`, level });
    }
  };
  pushPct("FL WING", damage.flWing);
  pushPct("FR WING", damage.frWing);
  pushPct("R WING", damage.rearWing);
  pushPct("FLOOR", damage.floor);
  pushPct("DIFFUSER", damage.diffuser);
  pushPct("SIDEPOD", damage.sidepod);

  if (damage.drsFault) {
    items.push({ label: "DRS", valueText: "FAULT", level: "severe" });
  }

  const wheelLabels = ["FL WHEEL", "FR WHEEL", "RL WHEEL", "RR WHEEL"];
  for (let i = 0; i < 4; i++) {
    const wheelDmg = Math.max(
      Number(damage.tyres?.[i] ?? 0),
      Number(damage.brakes?.[i] ?? 0)
    );
    pushPct(wheelLabels[i], wheelDmg, classifyF1WheelDamage);
  }

  const order = { severe: 0, moderate: 1, minor: 2, ok: 3 };
  return items.sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9));
}

/**
 * Extract active 5-zone GT3 body & suspension damage callout chips for ACC.
 */
export function getActiveAccDamageItems(damage) {
  if (!damage) return [];
  const items = [];
  const pushPts = (label, value) => {
    const pts = Math.round(Number(value ?? 0));
    if (pts > 0) {
      items.push({ label, valueText: `${pts} pts`, level: classifyAccDamage(pts) });
    }
  };
  pushPts("FRONT", damage.front);
  pushPts("REAR", damage.rear);
  pushPts("LEFT", damage.left);
  pushPts("RIGHT", damage.right);
  pushPts("AERO/CTR", damage.center);

  const suspLabels = ["FL SUSP", "FR SUSP", "RL SUSP", "RR SUSP"];
  for (let i = 0; i < 4; i++) {
    pushPts(suspLabels[i], damage.suspension?.[i]);
  }

  const order = { severe: 0, moderate: 1, minor: 2, ok: 3 };
  return items.sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9));
}

/**
 * Returns compound badge accent color matching F1 Pirelli / GT3 tyre branding.
 */
export function getCompoundColor(code) {
  switch (code) {
    case "S":
    case "SS":
      return "#ef4444";
    case "M":
      return "#eab308";
    case "H":
    case "D":
      return "#e4e4e7";
    case "I":
      return "#22c55e";
    case "W":
      return "#3b82f6";
    default:
      return "#a1a1aa";
  }
}
