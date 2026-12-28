const KG_TO_LBS = 2.20462;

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

/**
 * Smooth green -> yellow -> orange -> red gradient color for F1 tire wear (0% = fresh, 100% = worn).
 * - 0%–20%:  Fresh green (#22c55e)
 * - 20%–45%: Smooth blend green (#22c55e) -> yellow (#eab308)
 * - 45%–70%: Smooth blend yellow (#eab308) -> orange (#f97316) -> red (#ef4444)
 * - 70%+:    Critical red (#ef4444)
 */
export function getWearColor(wearPct) {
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
export function classifyWear(wearPct) {
  if (wearPct === null || wearPct === undefined || !Number.isFinite(Number(wearPct))) {
    return "muted";
  }
  const w = Number(wearPct);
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

export const DAMAGE_COLORS = {
  ok: "#22c55e",
  minor: "#eab308",
  moderate: "#f97316",
  severe: "#ef4444",
};

/**
 * Extract active body/physical damage callout chips (excludes engine/PU/gearbox/ERS).
 */
export function getActiveDamageItems(damage) {
  if (!damage) return [];
  const items = [];
  const pushPct = (label, value) => {
    const pct = Math.round(Number(value ?? 0));
    if (pct > 0) {
      items.push({ label, valueText: `${pct}%`, level: classifyDamage(pct) });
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
    pushPct(wheelLabels[i], wheelDmg);
  }

  const order = { severe: 0, moderate: 1, minor: 2, ok: 3 };
  return items.sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9));
}

/**
 * Returns compound badge accent color matching F1 Pirelli tyre branding.
 */
export function getCompoundColor(code) {
  switch (code) {
    case "S":
    case "SS":
      return "#ef4444";
    case "M":
      return "#eab308";
    case "H":
      return "#e4e4e7";
    case "I":
      return "#22c55e";
    case "W":
      return "#3b82f6";
    default:
      return "#a1a1aa";
  }
}
