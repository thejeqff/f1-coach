import type {
  CornerMetric,
  FullLapTrace60Hz,
  LapInputMetrics,
  LapSummary,
  LapTraceBundle,
  ParsedSessionPayload,
  RegulationYear,
  TelemetryEvent,
  TracePoint,
} from "../shared/types";
import { getTrackReference } from "../shared/f1ReferenceData";
import { cToF, formatLapTime, kgToLbs, kphToMph } from "../shared/units";
import type { ParseProgress, TelemetryAdapter } from "./adapter";

const PA_TO_PSI = 0.00014503773773;
const RAD_TO_DEG = 180 / Math.PI;
const MS_TO_KPH = 3.6;
const STARTUP_SYNC_WINDOW = 300;
const RAW_SRT_FILENAME_RE = /^F1\d{4}-(\d{13})\.csv$/i;

export const TRACK_ID_TO_CITY: Record<string, string> = {
  sakhir: "Sakhir",
  bahrain: "Sakhir",
  "bahrain international circuit": "Sakhir",
  jeddah: "Jeddah",
  "saudi arabia": "Jeddah",
  "jeddah corniche": "Jeddah",
  lusail: "Lusail",
  losail: "Lusail",
  qatar: "Lusail",
  "abu dhabi": "Abu Dhabi",
  "yas marina": "Abu Dhabi",
  imola: "Imola",
  "emilia romagna": "Imola",
  monaco: "Monaco",
  "monte carlo": "Monaco",
  barcelona: "Barcelona",
  catalunya: "Barcelona",
  spain: "Barcelona",
  madrid: "Madrid",
  madring: "Madrid",
  spielberg: "Spielberg",
  austria: "Spielberg",
  "red bull ring": "Spielberg",
  silverstone: "Silverstone",
  "great britain": "Silverstone",
  britain: "Silverstone",
  budapest: "Budapest",
  hungaroring: "Budapest",
  hungary: "Budapest",
  spa: "Spa",
  "spa-francorchamps": "Spa",
  "spa francorchamps": "Spa",
  belgium: "Spa",
  zandvoort: "Zandvoort",
  netherlands: "Zandvoort",
  monza: "Monza",
  italy: "Monza",
  baku: "Baku",
  azerbaijan: "Baku",
  melbourne: "Melbourne",
  "albert park": "Melbourne",
  australia: "Melbourne",
  shanghai: "Shanghai",
  china: "Shanghai",
  suzuka: "Suzuka",
  japan: "Suzuka",
  singapore: "Singapore",
  "marina bay": "Singapore",
  miami: "Miami",
  montreal: "Montreal",
  canada: "Montreal",
  "gilles villeneuve": "Montreal",
  austin: "Austin",
  texas: "Austin",
  cota: "Austin",
  "circuit of the americas": "Austin",
  mexico: "Mexico City",
  "mexico city": "Mexico City",
  "hermanos rodriguez": "Mexico City",
  "sao paulo": "Sao Paulo",
  brazil: "Sao Paulo",
  interlagos: "Sao Paulo",
  "las vegas": "Las Vegas",
  vegas: "Las Vegas",
  portimao: "Portimao",
  "paul ricard": "Paul Ricard",
  france: "Paul Ricard",
  sochi: "Sochi",
  hockenheim: "Hockenheim",
};

const TYRE_COMPOUND_MAP: Record<number, string> = {
  7: "Inter",
  8: "Wet",
  16: "C5 (Soft)",
  17: "C4 (Medium/Soft)",
  18: "C3 (Medium/Hard)",
  19: "C2 (Hard)",
  20: "C1 (Hard)",
  21: "C0 (Hardest)",
  22: "C6 (Ultra-Soft)",
};

const WEATHER_MAP: Record<number, string> = {
  0: "Clear",
  1: "Light Cloud",
  2: "Overcast",
  3: "Light Rain",
  4: "Heavy Rain",
  5: "Storm",
};

const SAFETY_CAR_MAP: Record<number, string> = {
  0: "None",
  1: "Full Safety Car",
  2: "Virtual Safety Car (VSC)",
  3: "Formation Lap",
};

const ERS_DEPLOY_MODE_MAP: Record<number, string> = {
  0: "None",
  1: "Medium",
  2: "Hotlap",
  3: "Overtake",
};

const FLAG_MAP: Record<number, string> = {
  0: "None",
  1: "Green",
  2: "Blue",
  3: "Yellow",
  4: "Red",
};

const GAME_MODE_MAP: Record<number, string> = {
  0: "Event / Custom",
  3: "Grand Prix",
  4: "Grand Prix",
  5: "Time Trial",
  6: "Splitscreen",
  7: "Online Multiplayer",
  15: "Online Weekly Event",
  17: "Story Mode (Braking Point)",
  27: "My Team Career",
  28: "Driver Career",
  29: "Co-op Career",
  30: "Challenge Career",
  75: "Story Mode (APXGP)",
  78: "Career / 2026 Season",
};

const SESSION_LENGTH_MAP: Record<number, string> = {
  0: "None / Practice-Quali-TT",
  2: "Very Short (3 Laps)",
  3: "Short (5 Laps)",
  4: "Medium (25%)",
  5: "Medium-Long (35%)",
  6: "Long (50%)",
  7: "Full (100%)",
};

const ASSIST_LABELS: Record<string, (v: number) => string> = {
  steeringAssist: (v) => (v > 0 ? "On" : "Off"),
  brakeAssist: (v) => (v === 0 ? "Off" : v === 1 ? "Low" : v === 2 ? "Medium" : "High"),
  gearAssist: (v) => (v === 1 ? "Manual" : v === 2 ? "Manual & Suggested" : v === 3 ? "Automatic" : `Mode ${v}`),
  pitAssist: (v) => (v > 0 ? "On" : "Off"),
  pitReleaseAssist: (v) => (v > 0 ? "On" : "Off"),
  ersAssist: (v) => (v > 0 ? "On" : "Off"),
  drsAssist: (v) => (v > 0 ? "On" : "Off"),
  absAssist: (v) => (v > 0 ? "On" : "Off"),
  tractionCtrlAssist: (v) => (v === 0 ? "Off" : v === 1 ? "Medium" : "Full"),
  racingLineAssist: (v) => (v === 0 ? "Off" : v === 1 ? "Corners Only" : "Full"),
};

const PRETTY_ASSIST_NAMES: Record<string, string> = {
  steeringAssist: "Steering Assist",
  brakeAssist: "Braking Assist",
  gearAssist: "Gearbox",
  pitAssist: "Pit Assist",
  pitReleaseAssist: "Pit Release Assist",
  ersAssist: "ERS Assist",
  drsAssist: "DRS Assist",
  absAssist: "Anti-Lock Brakes (ABS)",
  tractionCtrlAssist: "Traction Control",
  racingLineAssist: "Dynamic Racing Line",
};

const DAMAGE_WATCH: Array<[string, string]> = [
  ["front_left_wing_damage", "Front Left Wing"],
  ["front_right_wing_damage", "Front Right Wing"],
  ["rear_wing_damage", "Rear Wing"],
  ["floor_damage", "Floor"],
  ["diffuser_damage", "Diffuser"],
  ["sidepod_damage", "Sidepod"],
  ["drs_damage", "DRS"],
  ["ers_damage", "ERS"],
  ["gear_box_damage", "Gearbox"],
  ["engine_damage", "Engine"],
  ["ice_damage", "ICE"],
  ["mguk_damage", "MGU-K"],
  ["mguh_damage", "MGU-H"],
  ["es_damage", "Energy Store"],
  ["ce_damage", "Control Electronics"],
  ["tc_damage", "Turbocharger"],
];

const SETUP_COLS: Array<[string, string, "int" | "pct" | "deg" | "psi" | "kg"]> = [
  ["wing_setup_0", "Front Wing Aero", "int"],
  ["wing_setup_1", "Rear Wing Aero", "int"],
  ["diff_onThrottle_setup", "On-Throttle Diff", "pct"],
  ["diff_offThrottle_setup", "Off-Throttle Diff", "pct"],
  ["camber_setup_0", "Front Camber", "deg"],
  ["camber_setup_2", "Rear Camber", "deg"],
  ["toe_setup_0", "Front Toe", "deg"],
  ["toe_setup_2", "Rear Toe", "deg"],
  ["susp_spring_setup_0", "Front Suspension", "int"],
  ["susp_spring_setup_2", "Rear Suspension", "int"],
  ["arb_setup_0", "Front Anti-Roll Bar", "int"],
  ["arb_setup_1", "Rear Anti-Roll Bar", "int"],
  ["susp_height_setup_0", "Front Ride Height", "int"],
  ["susp_height_setup_2", "Rear Ride Height", "int"],
  ["brake_press_setup", "Brake Pressure", "pct"],
  ["brake_bias_setup", "Front Brake Bias", "pct"],
  ["brake_engine_setup", "Engine Braking", "pct"],
  ["tyre_press_setup_0", "Front Tyre Pressure", "psi"],
  ["tyre_press_setup_2", "Rear Tyre Pressure", "psi"],
  ["fuel_setup", "Fuel Setup", "kg"],
];

export function mapTrackToCity(trackRaw: string): string {
  const cleaned = (trackRaw || "").trim();
  if (!cleaned) return "Unknown Track";
  const key = cleaned.toLowerCase();
  if (TRACK_ID_TO_CITY[key]) return TRACK_ID_TO_CITY[key];
  for (const [alias, city] of Object.entries(TRACK_ID_TO_CITY)) {
    if (key.includes(alias) || alias.includes(key)) return city;
  }
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function decodeCompound(code: number): string {
  return TYRE_COMPOUND_MAP[Math.round(code)] ?? `Compound ${Math.round(code)}`;
}

export function decodeWeather(code: number): string {
  return WEATHER_MAP[Math.round(code)] ?? `Weather ${Math.round(code)}`;
}

function extractFilenameSessionHint(filename: string): string | null {
  if (RAW_SRT_FILENAME_RE.test(filename)) return null;
  const stem = filename.replace(/\.[^.]+$/, "").toLowerCase();
  const patterns: Array<[RegExp, string]> = [
    [/\btime[\s_-]*trial\b|\btt\b/, "TIME TRIAL"],
    [/\bfp\s*1\b/, "FP1"],
    [/\bfp\s*2\b/, "FP2"],
    [/\bfp\s*3\b/, "FP3"],
    [/\bfp\b|\bpractice\b/, "FP"],
    [/\bsq\s*1\b|\bsprint[\s_-]*quali(?:fying)?[\s_-]*1\b/, "SQ1"],
    [/\bsq\s*2\b|\bsprint[\s_-]*quali(?:fying)?[\s_-]*2\b/, "SQ2"],
    [/\bsq\s*3\b|\bsprint[\s_-]*quali(?:fying)?[\s_-]*3\b/, "SQ3"],
    [/\bsq\b|\bsprint[\s_-]*quali/, "SQ"],
    [/\bsprint\b/, "SPRINT"],
    [/\bq\s*1\b|\bquali(?:fying)?[\s_-]*1\b/, "Q1"],
    [/\bq\s*2\b|\bquali(?:fying)?[\s_-]*2\b/, "Q2"],
    [/\bq\s*3\b|\bquali(?:fying)?[\s_-]*3\b/, "Q3"],
    [/\bquali(?:fying)?\b|\bq\b/, "Q"],
    [/\bgp\b|\bgrand[\s_-]*prix\b|\brace\b/, "GP"],
  ];
  for (const [pat, label] of patterns) {
    if (pat.test(stem)) return label;
  }
  return null;
}

function extractRecordingTimestamp(filename: string): string {
  const m = RAW_SRT_FILENAME_RE.exec(filename);
  if (m) {
    const ms = Number(m[1]);
    if (Number.isFinite(ms) && ms > 1_000_000_000_000) {
      return new Date(ms).toISOString();
    }
  }
  return new Date().toISOString();
}

function classifySession(args: {
  ruleSet: number;
  gameMode: number;
  sessionLen: number;
  hasPitWindow: boolean;
  maxLapNum: number;
  fuelSetup: number;
  fuelMax: number;
  hasHotlapErs: boolean;
  todLabel: string;
  tyreLabel: string;
  filenameHint: string | null;
}): { sessionType: string; confidence: "high" | "medium" | "low"; reason: string } {
  const {
    ruleSet,
    gameMode,
    sessionLen,
    hasPitWindow,
    maxLapNum,
    fuelSetup,
    fuelMax,
    hasHotlapErs,
    todLabel,
    tyreLabel,
    filenameHint,
  } = args;

  if (ruleSet === 2 || gameMode === 5) {
    return { sessionType: "TIME TRIAL", confidence: "high", reason: "ruleSet=2 / Time Trial mode" };
  }
  if (ruleSet === 1) {
    if (filenameHint === "GP" || filenameHint === "SPRINT") {
      return { sessionType: filenameHint, confidence: "high", reason: `ruleSet=1 + filename hint (${filenameHint})` };
    }
    if (hasPitWindow) return { sessionType: "GP", confidence: "high", reason: "Race with mandatory pit window" };
    if (gameMode === 75) return { sessionType: "GP", confidence: "high", reason: "APXGP Story Mode Grand Prix" };
    if (maxLapNum >= 15) return { sessionType: "GP", confidence: "high", reason: `Race length (${maxLapNum + 1} laps)` };
    if (sessionLen >= 4 && fuelMax < 15) {
      return { sessionType: "SPRINT", confidence: "high", reason: "No-pit Sprint fuel load in 25%+/35%+ weekend" };
    }
    if (sessionLen >= 4 && fuelMax >= 15) {
      return { sessionType: "GP", confidence: "medium", reason: "GP fuel load in 25%+ weekend" };
    }
    if (sessionLen === 3) return { sessionType: "GP", confidence: "medium", reason: "5-lap Short/Online Race" };
    return { sessionType: "SPRINT", confidence: "medium", reason: "Short no-pit race" };
  }
  if (ruleSet === 0) {
    if (
      filenameHint &&
      ["FP", "FP1", "FP2", "FP3", "Q", "Q1", "Q2", "Q3", "SQ", "SQ1", "SQ2", "SQ3"].includes(filenameHint)
    ) {
      return { sessionType: filenameHint, confidence: "high", reason: `ruleSet=0 + filename hint (${filenameHint})` };
    }
    const ctx = [todLabel, tyreLabel, `fuel_setup=${Math.round(fuelSetup)}kg`].filter(Boolean).join(", ");
    if (hasHotlapErs || (fuelSetup <= 10 && fuelMax <= 8.5)) {
      return { sessionType: "Q", confidence: "medium", reason: `Quali (${ctx})` };
    }
    if (fuelSetup >= 15 || fuelMax > 8.5) {
      return { sessionType: "FP", confidence: "medium", reason: `Practice (${ctx})` };
    }
    return { sessionType: "FP", confidence: "low", reason: `Practice/Quali ruleSet=0 (${ctx})` };
  }
  if (filenameHint) return { sessionType: filenameHint, confidence: "medium", reason: `Filename hint (${filenameHint})` };
  return { sessionType: "GP", confidence: "low", reason: `Unrecognized ruleSet=${ruleSet}` };
}

class ModeCounter {
  private counts = new Map<string, number>();
  add(val: string | undefined) {
    if (val === undefined || val === "") return;
    this.counts.set(val, (this.counts.get(val) ?? 0) + 1);
  }
  dominant(ignore?: Set<string>): string | null {
    let bestKey: string | null = null;
    let bestCount = -1;
    for (const [k, c] of this.counts) {
      if (ignore && ignore.has(k)) continue;
      if (c > bestCount) {
        bestCount = c;
        bestKey = k;
      }
    }
    if (bestKey !== null) return bestKey;
    for (const [k, c] of this.counts) {
      if (c > bestCount) {
        bestCount = c;
        bestKey = k;
      }
    }
    return bestKey;
  }
}

interface RawLapAcc {
  lapNum: number;
  maxTime: number;
  minDist: number;
  maxDist: number;
  isValid: boolean;
  compound: number;
  tyreAge: number;
  fuelStart: number;
  fuelEnd: number;
  wear: [number, number, number, number];
  maxSpeed: number;
  tempSum: number;
  tempCount: number;
  maxTemp: number;
  ersEndPct: number;
  posEnd: number;
  lockupEvents: number;
  wheelspinEvents: number;
  lastLockupRow: number;
  lastSpinRow: number;
  rawPoints: TracePoint[];
  full60: FullLapTrace60Hz;
}

function createEmptyFullLap60Hz(lapNumber: number): FullLapTrace60Hz {
  return {
    version: 1,
    lap_number: lapNumber,
    sample_count: 0,
    d: [],
    t: [],
    spd: [],
    thr: [],
    brk: [],
    str: [],
    g: [],
    rpm: [],
    ers: [],
    ers_mode: [],
    aero: [],
    ot: [],
    gx: [],
    gy: [],
    x: [],
    y: [],
    slip: [[], [], [], []],
    tyre_t: [[], [], [], []],
    terrain: [[], [], [], []],
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function computeLapInputMetricsFrom60Hz(full: FullLapTrace60Hz): LapInputMetrics {
  const n = full.d.length;
  let overlapMs = 0;
  let overlapM = 0;
  let overlapEvents = 0;
  let currentOverlapMs = 0;
  let peakOverlapPct = 0;

  let brakeDragMs = 0;
  let brakeDragMaxPct = 0;

  let coastMs = 0;
  let coastM = 0;

  let totalDist = 0;
  let aeroOpenDist = 0;
  let overtakeUsedMs = 0;

  for (let i = 1; i < n; i++) {
    const dt = Math.max(0, Math.min(0.2, full.t[i] - full.t[i - 1]));
    const dtMs = dt * 1000;
    const dd = Math.max(0, Math.min(50, full.d[i] - full.d[i - 1]));
    const thr = full.thr[i];
    const brk = full.brk[i];
    const spd = full.spd[i];

    totalDist += dd;
    if (full.aero[i] > 0) aeroOpenDist += dd;
    if (full.ot[i] > 0) overtakeUsedMs += dtMs;

    if (thr >= 5 && brk >= 5) {
      overlapMs += dtMs;
      overlapM += dd;
      currentOverlapMs += dtMs;
      const ov = Math.min(thr, brk);
      if (ov > peakOverlapPct) peakOverlapPct = ov;
    } else if (currentOverlapMs > 0) {
      if (currentOverlapMs >= 50) overlapEvents++;
      currentOverlapMs = 0;
    }

    if (thr >= 80 && brk >= 0.5 && brk < 5) {
      brakeDragMs += dtMs;
      if (brk > brakeDragMaxPct) brakeDragMaxPct = brk;
    }

    if (thr < 5 && brk < 5 && spd > 30) {
      coastMs += dtMs;
      coastM += dd;
    }
  }
  if (currentOverlapMs >= 50) overlapEvents++;

  return {
    pedal_overlap_ms: Math.round(overlapMs),
    pedal_overlap_m: round1(overlapM),
    pedal_overlap_events: overlapEvents,
    peak_overlap_pct: round1(peakOverlapPct),
    brake_drag_ms: Math.round(brakeDragMs),
    brake_drag_max_pct: round1(brakeDragMaxPct),
    coast_ms: Math.round(coastMs),
    coast_m: round1(coastM),
    aero_open_pct: totalDist > 0 ? round1((aeroOpenDist / totalDist) * 100) : 0,
    overtake_used_ms: Math.round(overtakeUsedMs),
  };
}

export function computeInputMetricsFromTracePoints(points: TracePoint[]): LapInputMetrics {
  const n = points.length;
  let overlapMs = 0;
  let overlapM = 0;
  let overlapEvents = 0;
  let currentOverlapMs = 0;
  let peakOverlapPct = 0;
  let coastMs = 0;
  let coastM = 0;
  let totalDist = 0;
  let aeroOpenDist = 0;
  let overtakeUsedMs = 0;

  for (let i = 1; i < n; i++) {
    const dt = Math.max(0, Math.min(0.5, points[i].t - points[i - 1].t));
    const dtMs = dt * 1000;
    const dd = Math.max(0, Math.min(80, points[i].d - points[i - 1].d));
    const thr = points[i].thr;
    const brk = points[i].brk;
    const spd = points[i].spd;

    totalDist += dd;
    if (points[i].aero > 0) aeroOpenDist += dd;
    if (points[i].ot > 0) overtakeUsedMs += dtMs;

    if (thr >= 5 && brk >= 5) {
      overlapMs += dtMs;
      overlapM += dd;
      currentOverlapMs += dtMs;
      const ov = Math.min(thr, brk);
      if (ov > peakOverlapPct) peakOverlapPct = ov;
    } else if (currentOverlapMs > 0) {
      if (currentOverlapMs >= 50) overlapEvents++;
      currentOverlapMs = 0;
    }

    if (thr < 5 && brk < 5 && spd > 30) {
      coastMs += dtMs;
      coastM += dd;
    }
  }
  if (currentOverlapMs >= 50) overlapEvents++;

  return {
    pedal_overlap_ms: Math.round(overlapMs),
    pedal_overlap_m: round1(overlapM),
    pedal_overlap_events: overlapEvents,
    peak_overlap_pct: round1(peakOverlapPct),
    brake_drag_ms: 0,
    brake_drag_max_pct: 0,
    coast_ms: Math.round(coastMs),
    coast_m: round1(coastM),
    aero_open_pct: totalDist > 0 ? round1((aeroOpenDist / totalDist) * 100) : 0,
    overtake_used_ms: Math.round(overtakeUsedMs),
  };
}

/**
 * Adaptive 3:1 corner-focused downsampling per lap (ported from downsampler.py)
 * keeping ~500-700 high-fidelity points per lap for smooth charts & compact R2 storage.
 */
function downsampleLapTrace(points: TracePoint[], maxPoints = 650): TracePoint[] {
  const n = points.length;
  if (n <= maxPoints) return points;

  const hiIdx: number[] = [];
  const steadyIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1 || points[i].hi === 1) {
      hiIdx.push(i);
    } else {
      steadyIdx.push(i);
    }
  }

  const nHi = hiIdx.length;
  const nSteady = steadyIdx.length;
  const weightHi = 3.0;
  const denom = weightHi * nHi + nSteady;

  const pickEvenly = (arr: number[], count: number): number[] => {
    if (count <= 0 || arr.length === 0) return [];
    if (count >= arr.length) return arr;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const pos = Math.floor((i * (arr.length - 1)) / Math.max(1, count - 1));
      out.push(arr[pos]);
    }
    return out;
  };

  let picked: number[];
  if (denom <= 0) {
    picked = pickEvenly(
      Array.from({ length: n }, (_, i) => i),
      maxPoints
    );
  } else {
    const rawHi = Math.round(maxPoints * ((weightHi * nHi) / denom));
    const minSteady = nSteady > 0 ? Math.min(nSteady, Math.max(1, Math.floor(maxPoints * 0.15))) : 0;
    let keepHi = Math.min(nHi, Math.max(1, Math.min(rawHi, maxPoints - minSteady)));
    const keepSteady = Math.min(nSteady, Math.max(0, maxPoints - keepHi));
    if (keepHi + keepSteady < maxPoints && keepHi < nHi) {
      keepHi = Math.min(nHi, maxPoints - keepSteady);
    }
    picked = [...pickEvenly(hiIdx, keepHi), ...pickEvenly(steadyIdx, keepSteady)].sort((a, b) => a - b);
  }

  return picked.map((idx) => points[idx]);
}

function matchCornerRefName(
  distM: number,
  trackLengthM: number,
  ref: ReturnType<typeof getTrackReference>,
  fallbackIndex: number
): string {
  let cornerName = `Corner ${fallbackIndex}`;
  if (ref) {
    const pct = distM / trackLengthM;
    let bestRef = null;
    let bestDiff = 0.085;
    for (const c of ref.corners) {
      const diff = Math.abs(c.approx_dist_pct - pct);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestRef = c;
      }
    }
    if (bestRef) {
      cornerName = bestRef.name ? `${bestRef.turn} (${bestRef.name})` : bestRef.turn;
    }
  }
  return cornerName;
}

/**
 * Smooth speed with a physical distance-based sliding window (~25m total width) so corner
 * detection behaves identically at 60 Hz (~5,000 samples/lap) and sparser rates (~650 pts/lap).
 */
function smoothSpeedByDistance(dists: number[], speeds: number[], halfWindowM = 12.5): number[] {
  const n = speeds.length;
  const smooth = new Array<number>(n);
  let left = 0;
  let right = 0;
  let sum = 0;

  for (let i = 0; i < n; i++) {
    const center = dists[i];
    while (right < n && dists[right] - center <= halfWindowM) {
      sum += speeds[right];
      right++;
    }
    while (left < i && center - dists[left] > halfWindowM) {
      sum -= speeds[left];
      left++;
    }
    const count = Math.max(1, right - left);
    smooth[i] = sum / count;
  }

  return smooth;
}

/**
 * Detect corners deterministically from un-downsampled 60 Hz arrays and compute
 * trail braking, entry/exit pedal overlap, coasting, heavy-brake steering,
 * per-wheel lockups/wheelspin, kerb contact, and off-track flags.
 */
function detectLapCorners60Hz(
  full: FullLapTrace60Hz,
  trackLengthM: number,
  trackCity: string
): CornerMetric[] {
  const n = full.d.length;
  if (n < 25 || trackLengthM <= 0) return [];

  const smooth = smoothSpeedByDistance(full.d, full.spd, 12.5);
  const corners: CornerMetric[] = [];
  const ref = getTrackReference(trackCity);
  let lastApexDist = -999;
  let leftRef = 0;
  let rightRef = 0;

  for (let i = 3; i < n - 3; i++) {
    const dist = full.d[i];
    while (leftRef < i - 2 && dist - full.d[leftRef + 1] >= 15) leftRef++;
    while (rightRef < n - 1 && (rightRef < i + 2 || full.d[rightRef] - dist < 15)) rightRef++;
    const safeLeft = Math.min(i - 2, Math.max(0, leftRef));
    const safeRight = Math.max(i + 2, Math.min(n - 1, rightRef));

    const v = smooth[i];
    if (
      v <= smooth[i - 1] &&
      v <= smooth[i + 1] &&
      v < smooth[safeLeft] &&
      v < smooth[safeRight]
    ) {
      if (dist - lastApexDist < 140) continue;

      // Look back up to 220m for entry speed, brake start, and braking-zone bounds
      let entrySpeed = v;
      let brakeStart: number | null = null;
      let brakeStartIdx: number | null = null;
      let maxBrake = 0;
      let minGear = full.g[i];
      let startDist = Math.max(0, dist - 150);
      let backIdx = i;

      for (let j = i; j >= 0 && dist - full.d[j] <= 220; j--) {
        backIdx = j;
        if (full.spd[j] > entrySpeed) entrySpeed = full.spd[j];
        if (full.brk[j] > maxBrake) maxBrake = full.brk[j];
        if (full.brk[j] >= 8) {
          brakeStart = full.d[j];
          brakeStartIdx = j;
          startDist = full.d[j];
        }
        if (full.g[j] > 0 && full.g[j] < minGear) minGear = full.g[j];
      }

      const speedDrop = entrySpeed - v;
      const isCorner = speedDrop >= 22 || (Math.abs(full.gy[i]) >= 1.8 && Math.abs(full.str[i]) >= 0.08);
      if (!isCorner) continue;

      // Look ahead up to 160m for exit speed & full/strong throttle-on point
      let exitSpeed = v;
      let throttleOn: number | null = null;
      let exitDist = Math.min(trackLengthM, dist + 140);
      let fwdIdx = i;
      for (let j = i; j < n && full.d[j] - dist <= 160; j++) {
        fwdIdx = j;
        if (full.spd[j] > exitSpeed) exitSpeed = full.spd[j];
        if (throttleOn === null && full.thr[j] >= 80) {
          throttleOn = full.d[j];
        }
        exitDist = full.d[j];
      }

      // Compute 60 Hz corner pedal/trail-brake/slip/kerb diagnostics across [backIdx..fwdIdx]
      let entryOverlapMs = 0;
      let exitOverlapMs = 0;
      let peakOverlapPct = 0;
      let coastMs = 0;
      let coastM = 0;
      let steeringAtHeavyBrake = 0;
      let trailFirstM: number | null = null;
      let trailEndM: number | null = null;
      let kerbUsed = false;
      let offTrack = false;
      const lockupSet = new Set<"FL" | "FR">();
      const spinSet = new Set<"RL" | "RR">();

      const trailSearchStart = brakeStartIdx ?? backIdx;
      for (let j = backIdx; j <= fwdIdx; j++) {
        const dt = j > 0 ? Math.max(0, Math.min(0.2, full.t[j] - full.t[j - 1])) : 0;
        const dtMs = dt * 1000;
        const dd = j > 0 ? Math.max(0, Math.min(50, full.d[j] - full.d[j - 1])) : 0;
        const thr = full.thr[j];
        const brk = full.brk[j];
        const strAbs = Math.abs(full.str[j]);

        if (thr >= 5 && brk >= 5) {
          if (j <= i) entryOverlapMs += dtMs;
          else exitOverlapMs += dtMs;
          const ov = Math.min(thr, brk);
          if (ov > peakOverlapPct) peakOverlapPct = ov;
        }

        if (thr < 5 && brk < 5 && full.spd[j] > 30) {
          coastMs += dtMs;
          coastM += dd;
        }

        if (brk >= 80 && strAbs > steeringAtHeavyBrake) {
          steeringAtHeavyBrake = strAbs;
        }

        if (
          brakeStart !== null &&
          j >= trailSearchStart &&
          full.d[j] <= dist + 60 &&
          brk >= 2 &&
          strAbs >= 0.06
        ) {
          if (trailFirstM === null) trailFirstM = full.d[j];
          trailEndM = full.d[j];
        }

        if (brk >= 40) {
          if (full.slip[0][j] < -0.18) lockupSet.add("FL");
          if (full.slip[1][j] < -0.18) lockupSet.add("FR");
        }
        if (thr >= 50) {
          if (full.slip[2][j] > 0.18) spinSet.add("RL");
          if (full.slip[3][j] > 0.18) spinSet.add("RR");
        }

        const ter0 = full.terrain[0][j];
        const ter1 = full.terrain[1][j];
        const ter2 = full.terrain[2][j];
        const ter3 = full.terrain[3][j];
        if (ter0 === 1 || ter1 === 1 || ter2 === 1 || ter3 === 1) {
          kerbUsed = true;
        }
        const offCount = (ter0 >= 2 ? 1 : 0) + (ter1 >= 2 ? 1 : 0) + (ter2 >= 2 ? 1 : 0) + (ter3 >= 2 ? 1 : 0);
        if (offCount >= 2) {
          offTrack = true;
        }
      }

      lastApexDist = dist;
      const trailDist =
        trailFirstM !== null && trailEndM !== null && trailEndM >= trailFirstM
          ? Math.round(trailEndM - trailFirstM)
          : null;

      corners.push({
        corner_index: corners.length + 1,
        name: matchCornerRefName(dist, trackLengthM, ref, corners.length + 1),
        start_dist_m: Math.round(startDist),
        apex_dist_m: Math.round(dist),
        exit_dist_m: Math.round(exitDist),
        entry_speed_kph: round1(entrySpeed),
        min_speed_kph: round1(v),
        exit_speed_kph: round1(exitSpeed),
        brake_start_m: brakeStart !== null ? Math.round(brakeStart) : null,
        max_brake_pct: Math.round(maxBrake),
        min_gear: minGear,
        throttle_on_m: throttleOn !== null ? Math.round(throttleOn) : null,
        trail_brake_end_m: trailEndM !== null ? Math.round(trailEndM) : null,
        trail_brake_dist_m: trailDist,
        entry_overlap_ms: Math.round(entryOverlapMs),
        exit_overlap_ms: Math.round(exitOverlapMs),
        peak_overlap_pct: round1(peakOverlapPct),
        coast_ms: Math.round(coastMs),
        coast_m: round1(coastM),
        steering_at_heavy_brake: round3(steeringAtHeavyBrake),
        lockup_wheels: [...lockupSet],
        wheelspin_wheels: [...spinSet],
        kerb_used: kerbUsed,
        off_track: offTrack,
      });
    }
  }

  return corners;
}

/**
 * Fallback corner detector for legacy 650-point TracePoint bundles.
 */
export function detectLapCorners(points: TracePoint[], trackLengthM: number, trackCity: string): CornerMetric[] {
  if (points.length < 25 || trackLengthM <= 0) return [];
  const full = createEmptyFullLap60Hz(0);
  full.sample_count = points.length;
  for (const p of points) {
    full.d.push(p.d);
    full.t.push(p.t);
    full.spd.push(p.spd);
    full.thr.push(p.thr);
    full.brk.push(p.brk);
    full.str.push(p.str);
    full.g.push(p.g);
    full.rpm.push(p.rpm);
    full.ers.push(p.ers);
    full.ers_mode.push(0);
    full.aero.push(p.aero);
    full.ot.push(p.ot);
    full.gx.push(p.gx);
    full.gy.push(p.gy);
    full.x.push(p.x);
    full.y.push(p.y);
    full.slip[0].push(0);
    full.slip[1].push(0);
    full.slip[2].push(0);
    full.slip[3].push(0);
    full.tyre_t[0].push(0);
    full.tyre_t[1].push(0);
    full.tyre_t[2].push(0);
    full.tyre_t[3].push(0);
    full.terrain[0].push(0);
    full.terrain[1].push(0);
    full.terrain[2].push(0);
    full.terrain[3].push(0);
  }
  return detectLapCorners60Hz(full, trackLengthM, trackCity);
}

export class F1SrtAdapter implements TelemetryAdapter {
  readonly id = "ea_f1_srt";
  readonly displayName = "EA Sports F1 25 (SRT)";

  canHandle(headerColumns: string[]): boolean {
    const set = new Set(headerColumns);
    const hasCore =
      set.has("carId") &&
      set.has("trackId") &&
      set.has("validBin") &&
      set.has("lap_number") &&
      set.has("lap_distance");
    const hasF1 =
      set.has("regulations_2026") ||
      set.has("activeAero_mode") ||
      set.has("ers_store") ||
      set.has("ruleSet");
    return hasCore && hasF1;
  }

  parseLines(filename: string, totalBytes: number, onProgress?: (p: ParseProgress) => void) {
    let headerParsed = false;
    let colIdx: Record<string, number> = {};
    let bytesRead = 0;
    let rowsProcessed = 0;
    let validRows = 0;

    // Post-sync mode counters (skip first 250 valid rows when enough rows exist)
    const allCounters = new Map<string, ModeCounter>();
    const postSyncCounters = new Map<string, ModeCounter>();

    const trackCols = [
      "carId",
      "trackId",
      "trackLength",
      "regulations_2026",
      "gameMode",
      "ruleSet",
      "sessionLength",
      "eqCarPerf",
      "weather",
      "track_temp",
      "air_temp",
      "pitSpeedLimit",
      "startGridPosition",
      "pitIdealLap",
      "pitLatestLap",
      "pitRejoinPos",
      "tyre_compound_0",
      "ers_harv_limit",
      ...Object.keys(ASSIST_LABELS),
      ...SETUP_COLS.map(([c]) => c),
    ];
    for (const c of trackCols) {
      allCounters.set(c, new ModeCounter());
      postSyncCounters.set(c, new ModeCounter());
    }

    let hasPitWindow = false;
    let hasHotlapErs = false;
    let fuelMax = 0;
    let todMin = Infinity;
    let maxLapNum = 0;

    // Lap accumulators (preserve chronological insertion order)
    const lapsMap = new Map<number, RawLapAcc>();

    // State-change event tracking
    const events: TelemetryEvent[] = [];
    let prevCompound: number | null = null;
    let prevPitStatus: number | null = null;
    let pitMaxStop = 0;
    let pitMaxLane = 0;
    let prevWeather: number | null = null;
    let lastLoggedTrackTemp: number | null = null;
    let lastLoggedAirTemp: number | null = null;
    let prevSc: number | null = null;
    let prevFlag: number | null = null;
    let prevPos: number | null = null;
    let prevErsMode: number | null = null;
    let ersModeChanges = 0;
    let prevBrakeBias: number | null = null;
    let prevDiffOn: number | null = null;
    let prevWarnings = 0;
    let prevCornerCuts = 0;
    let prevPenalties = 0;
    let prevOffTrack = false;
    let lastOffTrackRow = -1000;
    let prevGear = 0;
    let prevAero = 0;
    let prevOvertake = 0;
    const lastDamagePct = new Map<string, number>();

    const getVal = (parts: string[], name: string): string => {
      const idx = colIdx[name];
      return idx !== undefined && idx < parts.length ? parts[idx] : "";
    };
    const getNum = (parts: string[], name: string, fallback = 0): number => {
      const raw = getVal(parts, name);
      if (!raw) return fallback;
      const n = Number(raw);
      return Number.isFinite(n) ? n : fallback;
    };

    const feedLine = (line: string, bytesDelta: number) => {
      bytesRead += bytesDelta;
      if (!line) return;

      if (!headerParsed) {
        const cols = line.split("\t").map((c) => c.trim());
        cols.forEach((c, i) => {
          colIdx[c] = i;
        });
        headerParsed = true;
        return;
      }

      rowsProcessed++;
      if (onProgress && rowsProcessed % 4000 === 0) {
        onProgress({ bytesRead, totalBytes, rowsProcessed, stage: "reading" });
      }

      const parts = line.split("\t");
      const validBin = getNum(parts, "validBin", 1);
      if (validBin !== 1) return;

      const rawLap = getNum(parts, "lap_number", -1);
      if (rawLap < 0) return;

      validRows++;
      const lapNum = Math.round(rawLap) + 1; // 1-based lap number like Telemetry downsampler
      if (rawLap > maxLapNum) maxLapNum = Math.round(rawLap);

      // Update mode counters (every 4th row to keep 170MB files ultra-fast)
      if (validRows <= 400 || validRows % 4 === 0) {
        for (const c of trackCols) {
          const v = getVal(parts, c);
          if (v !== "") {
            allCounters.get(c)!.add(v);
            if (validRows > 250) postSyncCounters.get(c)!.add(v);
          }
        }
      }

      const pitIdeal = getNum(parts, "pitIdealLap", -1);
      if (pitIdeal > 0) hasPitWindow = true;
      const ersMode = Math.round(getNum(parts, "ers_deployMode", 0));
      if (ersMode === 2) hasHotlapErs = true;
      const fuel = getNum(parts, "fuel", 0);
      if (fuel > fuelMax) fuelMax = fuel;
      const tod = getNum(parts, "timeOfDay", -1);
      if (tod >= 0 && tod < 1440 && tod < todMin) todMin = tod;

      const lapDist = getNum(parts, "lap_distance", 0);
      const lapTime = getNum(parts, "lap_time", 0);
      const lapInvalid = getNum(parts, "lap_time_invalid", 0) > 0;

      const vx = getNum(parts, "velocity_X", 0);
      const vy = getNum(parts, "velocity_Y", 0);
      const vz = getNum(parts, "velocity_Z", 0);
      const speedKph = Math.hypot(vx, vy, vz) * MS_TO_KPH;

      const throttle = getNum(parts, "throttle", 0);
      const brake = getNum(parts, "brake", 0);
      const steering = getNum(parts, "steering", 0);
      const gear = Math.round(getNum(parts, "gear", 0));
      const rpm = Math.round(getNum(parts, "rpm", 0));
      const ersStorePct = (getNum(parts, "ers_store", 0) / 4_000_000) * 100;
      const activeAero = Math.round(getNum(parts, "activeAero_mode", 0));
      const drs = Math.round(getNum(parts, "drs", 0));
      const overtake = Math.round(getNum(parts, "overtake", 0));
      const gx = getNum(parts, "gforce_X", 0);
      const gy = getNum(parts, "gforce_Y", 0);
      const posX = getNum(parts, "world_position_X", 0);
      const posY = getNum(parts, "world_position_Y", 0);

      const slip0 = getNum(parts, "wheel_slip_ratio_0", 0);
      const slip1 = getNum(parts, "wheel_slip_ratio_1", 0);
      const slip2 = getNum(parts, "wheel_slip_ratio_2", 0);
      const slip3 = getNum(parts, "wheel_slip_ratio_3", 0);
      const maxAbsSlip = Math.max(Math.abs(slip0), Math.abs(slip1), Math.abs(slip2), Math.abs(slip3));

      const compound = Math.round(getNum(parts, "tyre_compound_0", -1));
      const tyreAge = Math.round(getNum(parts, "tyres_age", 0));
      const w0 = getNum(parts, "tyre_wear_0", 0) * 100;
      const w1 = getNum(parts, "tyre_wear_1", 0) * 100;
      const w2 = getNum(parts, "tyre_wear_2", 0) * 100;
      const w3 = getNum(parts, "tyre_wear_3", 0) * 100;

      const t0 = getNum(parts, "tyre_temp_0", 0);
      const t1 = getNum(parts, "tyre_temp_1", 0);
      const t2 = getNum(parts, "tyre_temp_2", 0);
      const t3 = getNum(parts, "tyre_temp_3", 0);
      const avgRowTemp = (t0 + t1 + t2 + t3) / 4;
      const maxRowTemp = Math.max(t0, t1, t2, t3);

      const ter0 = Math.round(getNum(parts, "terrain_0", 0));
      const ter1 = Math.round(getNum(parts, "terrain_1", 0));
      const ter2 = Math.round(getNum(parts, "terrain_2", 0));
      const ter3 = Math.round(getNum(parts, "terrain_3", 0));

      const racePos = Math.round(getNum(parts, "race_position", 0));
      const aeroSignal = activeAero > 0 ? activeAero : drs;

      // High-interest corner/action flag (ported from downsampler.py)
      const isHighInterest =
        brake > 0.02 ||
        Math.abs(steering) > 0.06 ||
        gear !== prevGear ||
        aeroSignal !== prevAero ||
        overtake !== prevOvertake ||
        maxAbsSlip > 0.12;
      prevGear = gear;
      prevAero = aeroSignal;
      prevOvertake = overtake;

      let acc = lapsMap.get(lapNum);
      if (!acc) {
        acc = {
          lapNum,
          maxTime: lapTime,
          minDist: lapDist,
          maxDist: lapDist,
          isValid: !lapInvalid,
          compound,
          tyreAge,
          fuelStart: fuel,
          fuelEnd: fuel,
          wear: [w0, w1, w2, w3],
          maxSpeed: speedKph,
          tempSum: 0,
          tempCount: 0,
          maxTemp: 0,
          ersEndPct: ersStorePct,
          posEnd: racePos,
          lockupEvents: 0,
          wheelspinEvents: 0,
          lastLockupRow: -100,
          lastSpinRow: -100,
          rawPoints: [],
          full60: createEmptyFullLap60Hz(lapNum),
        };
        lapsMap.set(lapNum, acc);
      }

      if (lapTime > acc.maxTime) acc.maxTime = lapTime;
      if (lapDist < acc.minDist) acc.minDist = lapDist;
      if (lapDist > acc.maxDist) acc.maxDist = lapDist;
      if (lapInvalid) acc.isValid = false;
      if (compound > 0) acc.compound = compound;
      acc.tyreAge = tyreAge;
      acc.fuelEnd = fuel;
      acc.wear = [w0, w1, w2, w3];
      if (speedKph > acc.maxSpeed) acc.maxSpeed = speedKph;
      if (avgRowTemp > 0) {
        acc.tempSum += avgRowTemp;
        acc.tempCount++;
        if (maxRowTemp > acc.maxTemp) acc.maxTemp = maxRowTemp;
      }
      acc.ersEndPct = ersStorePct;
      if (racePos > 0) acc.posEnd = racePos;

      // Lockup detection: heavy braking + front wheel slip < -0.18 (debounced 40 rows)
      if (brake > 0.4 && (slip0 < -0.18 || slip1 < -0.18) && validRows - acc.lastLockupRow > 40) {
        acc.lockupEvents++;
        acc.lastLockupRow = validRows;
      }
      // Wheelspin detection: strong throttle + rear wheel slip > 0.18 (debounced 40 rows)
      if (throttle > 0.5 && (slip2 > 0.18 || slip3 > 0.18) && validRows - acc.lastSpinRow > 40) {
        acc.wheelspinEvents++;
        acc.lastSpinRow = validRows;
      }

      // Retain every single valid 60 Hz sample in compact columnar arrays for R2 per-lap storage
      const f60 = acc.full60;
      f60.d.push(round1(lapDist));
      f60.t.push(round3(lapTime));
      f60.spd.push(round1(speedKph));
      f60.thr.push(round1(throttle * 100));
      f60.brk.push(round1(brake * 100));
      f60.str.push(round3(steering));
      f60.g.push(gear);
      f60.rpm.push(rpm);
      f60.ers.push(round1(ersStorePct));
      f60.ers_mode.push(ersMode);
      f60.aero.push(aeroSignal);
      f60.ot.push(overtake);
      f60.gx.push(round2(gx));
      f60.gy.push(round2(gy));
      f60.x.push(round1(posX));
      f60.y.push(round1(posY));
      f60.slip[0].push(round3(slip0));
      f60.slip[1].push(round3(slip1));
      f60.slip[2].push(round3(slip2));
      f60.slip[3].push(round3(slip3));
      f60.tyre_t[0].push(round1(t0));
      f60.tyre_t[1].push(round1(t1));
      f60.tyre_t[2].push(round1(t2));
      f60.tyre_t[3].push(round1(t3));
      f60.terrain[0].push(ter0);
      f60.terrain[1].push(ter1);
      f60.terrain[2].push(ter2);
      f60.terrain[3].push(ter3);
      f60.sample_count++;

      // Pre-stride raw points to ~3m/8m spacing for the fast Studio UI chart bundle
      const lastPt = acc.rawPoints[acc.rawPoints.length - 1];
      const distStep = lastPt ? lapDist - lastPt.d : 999;
      if (!lastPt || distStep >= (isHighInterest ? 3 : 8)) {
        acc.rawPoints.push({
          d: round1(lapDist),
          t: round3(lapTime),
          spd: round1(speedKph),
          thr: Math.round(throttle * 100),
          brk: Math.round(brake * 100),
          str: round3(steering),
          g: gear,
          rpm,
          ers: round1(ersStorePct),
          aero: aeroSignal,
          ot: overtake,
          gx: round2(gx),
          gy: round2(gy),
          x: round1(posX),
          y: round1(posY),
          hi: isHighInterest ? 1 : 0,
        });
      }

      // --- State-change Event Scanner (ported from analyzer.py) ---
      const pushEvent = (category: TelemetryEvent["category"], message: string) => {
        if (events.length < 1000) {
          events.push({
            lap: lapNum,
            distance_m: Math.round(lapDist),
            lap_time_s: round2(lapTime),
            category,
            message,
          });
        }
      };

      if (compound > 0) {
        if (prevCompound !== null && compound !== prevCompound) {
          pushEvent("TYRE", `Compound changed: ${decodeCompound(prevCompound)} -> ${decodeCompound(compound)}`);
        }
        prevCompound = compound;
      }

      const pitStatus = Math.round(getNum(parts, "pit_status", 0));
      if (pitStatus > 0) {
        pitMaxStop = Math.max(pitMaxStop, getNum(parts, "pitStopTime", 0));
        pitMaxLane = Math.max(pitMaxLane, getNum(parts, "pitLaneTime", 0));
      }
      if (prevPitStatus !== null && pitStatus !== prevPitStatus) {
        if (prevPitStatus === 0 && pitStatus > 0) {
          pitMaxStop = 0;
          pitMaxLane = 0;
          pushEvent("PIT", "Entered pit lane");
        } else if (prevPitStatus > 0 && pitStatus === 0) {
          const details: string[] = [];
          if (pitMaxStop > 0.1) details.push(`stationary ${pitMaxStop.toFixed(2)}s`);
          if (pitMaxLane > 0.1) details.push(`lane ${pitMaxLane.toFixed(1)}s`);
          pushEvent("PIT", `Exited pit lane${details.length ? ` (${details.join(", ")})` : ""}`);
        }
      }
      prevPitStatus = pitStatus;

      const weather = Math.round(getNum(parts, "weather", 0));
      if (prevWeather !== null && weather !== prevWeather) {
        pushEvent("WEATHER", `Weather changed: ${decodeWeather(prevWeather)} -> ${decodeWeather(weather)}`);
      }
      prevWeather = weather;

      const trackTemp = getNum(parts, "track_temp", 0);
      if (trackTemp > 0) {
        if (lastLoggedTrackTemp === null) {
          lastLoggedTrackTemp = trackTemp;
        } else if (validRows >= STARTUP_SYNC_WINDOW && Math.abs(trackTemp - lastLoggedTrackTemp) >= 1.0) {
          pushEvent("WEATHER", `Track Temp: ${lastLoggedTrackTemp.toFixed(1)} C -> ${trackTemp.toFixed(1)} C`);
          lastLoggedTrackTemp = trackTemp;
        }
      }

      const airTemp = getNum(parts, "air_temp", 0);
      if (airTemp > 0) {
        if (lastLoggedAirTemp === null) {
          lastLoggedAirTemp = airTemp;
        } else if (validRows >= STARTUP_SYNC_WINDOW && Math.abs(airTemp - lastLoggedAirTemp) >= 1.0) {
          pushEvent("WEATHER", `Air Temp: ${lastLoggedAirTemp.toFixed(1)} C -> ${airTemp.toFixed(1)} C`);
          lastLoggedAirTemp = airTemp;
        }
      }

      const sc = Math.round(getNum(parts, "safetyCarStatus", 0));
      if (prevSc !== null && sc !== prevSc) {
        pushEvent(
          "SAFETY_CAR",
          `Safety Car: ${SAFETY_CAR_MAP[prevSc] ?? prevSc} -> ${SAFETY_CAR_MAP[sc] ?? sc}`
        );
      }
      prevSc = sc;

      const flag = Math.round(getNum(parts, "flags_status", 0));
      if (prevFlag !== null && flag !== prevFlag) {
        pushEvent("FLAG", `Track Flag: ${FLAG_MAP[prevFlag] ?? prevFlag} -> ${FLAG_MAP[flag] ?? flag}`);
      }
      prevFlag = flag;

      if (racePos > 0) {
        if (prevPos !== null && racePos !== prevPos && validRows > STARTUP_SYNC_WINDOW) {
          const dir = racePos < prevPos ? "Gained" : "Lost";
          pushEvent("POSITION", `${dir} position: P${prevPos} -> P${racePos}`);
        }
        prevPos = racePos;
      }

      if (prevErsMode !== null && ersMode !== prevErsMode) {
        ersModeChanges++;
        if (ersModeChanges <= 60) {
          pushEvent(
            "ERS",
            `ERS Deploy Mode: ${ERS_DEPLOY_MODE_MAP[prevErsMode] ?? prevErsMode} -> ${ERS_DEPLOY_MODE_MAP[ersMode] ?? ersMode}`
          );
        }
      }
      prevErsMode = ersMode;

      if (validRows > STARTUP_SYNC_WINDOW) {
        const bb = getNum(parts, "front_brake_bias", 0) * 100;
        if (bb > 0) {
          if (prevBrakeBias !== null && Math.abs(bb - prevBrakeBias) >= 0.5) {
            pushEvent("SETUP", `Brake Bias adjusted: ${Math.round(prevBrakeBias)}% -> ${Math.round(bb)}%`);
          }
          prevBrakeBias = bb;
        }
        const diffOn = getNum(parts, "diff_onThrottle_setup", 0) * 100;
        if (diffOn > 0) {
          if (prevDiffOn !== null && Math.abs(diffOn - prevDiffOn) >= 0.5) {
            pushEvent("SETUP", `On-Throttle Diff adjusted: ${Math.round(prevDiffOn)}% -> ${Math.round(diffOn)}%`);
          }
          prevDiffOn = diffOn;
        }
      }

      const warnings = getNum(parts, "warnings", 0);
      if (warnings > prevWarnings) {
        pushEvent("PENALTY", `Track Warning: ${prevWarnings} -> ${warnings}`);
      }
      prevWarnings = warnings;

      const cornerCuts = getNum(parts, "corner_cut_warnings", 0);
      if (cornerCuts > prevCornerCuts) {
        pushEvent("PENALTY", `Corner-Cut Warning: ${prevCornerCuts} -> ${cornerCuts}`);
      }
      prevCornerCuts = cornerCuts;

      const penalties = getNum(parts, "penalties", 0);
      if (penalties > prevPenalties) {
        pushEvent("PENALTY", `Time Penalty: ${prevPenalties}s -> ${penalties}s`);
      }
      prevPenalties = penalties;

      // Damage spikes & pit-stop repairs
      for (const [col, label] of DAMAGE_WATCH) {
        const pct = round1(getNum(parts, col, 0) * 100);
        const prev = lastDamagePct.get(col);
        if (prev === undefined) {
          lastDamagePct.set(col, pct);
        } else {
          const delta = pct - prev;
          if (delta >= 1.0) {
            pushEvent("DAMAGE", `${label} damage: ${Math.round(prev)}% -> ${Math.round(pct)}%`);
            lastDamagePct.set(col, pct);
          } else if (delta <= -5.0) {
            pushEvent("REPAIR", `${label} repaired: ${Math.round(prev)}% -> ${Math.round(pct)}%`);
            lastDamagePct.set(col, pct);
          }
        }
      }

      // Off-track excursions (>=2 wheels on terrain >= 2, debounced by 150 rows)
      const offCount =
        (ter0 >= 2 ? 1 : 0) +
        (ter1 >= 2 ? 1 : 0) +
        (ter2 >= 2 ? 1 : 0) +
        (ter3 >= 2 ? 1 : 0);
      const isOff = offCount >= 2;
      if (isOff && !prevOffTrack && validRows - lastOffTrackRow >= 150) {
        pushEvent("OFF_TRACK", `Off-track excursion (${offCount} wheels off tarmac/kerb)`);
        lastOffTrackRow = validRows;
      }
      prevOffTrack = isOff;
    };

    const getDominant = (col: string, ignore?: Set<string>): string | null => {
      const counter = validRows > 500 ? postSyncCounters.get(col) : allCounters.get(col);
      return counter?.dominant(ignore) ?? allCounters.get(col)?.dominant(ignore) ?? null;
    };

    const finalizeWithFullTraces = (): {
      payload: ParsedSessionPayload;
      fullLaps60Hz: FullLapTrace60Hz[];
    } => {
      if (onProgress) {
        onProgress({ bytesRead, totalBytes, rowsProcessed, stage: "analyzing" });
      }

      const trackRaw = getDominant("trackId") ?? "Unknown";
      const trackCity = mapTrackToCity(trackRaw);
      const trackLengthM = Math.round(Number(getDominant("trackLength") ?? 0)) || 0;
      const carId = getDominant("carId") ?? "Unknown";

      const regVal = Math.round(Number(getDominant("regulations_2026", new Set(["-1"])) ?? 0));
      const carUpper = carId.toUpperCase();
      let regulationYear: RegulationYear = "2025";
      if (regVal === 1 || carUpper.includes("'26") || carUpper.includes(" 26")) {
        regulationYear = "2026";
      } else if (carUpper.includes("'24") || carUpper.includes("APXGP") || carUpper.includes(" 24")) {
        regulationYear = "2024";
      }

      const gameMode = Math.round(Number(getDominant("gameMode", new Set(["0"])) ?? 0));
      const ruleSet = Math.round(Number(getDominant("ruleSet", new Set(["-1"])) ?? -1));
      const sessionLen = Math.round(Number(getDominant("sessionLength") ?? 0));
      const eqPerf = Math.round(Number(getDominant("eqCarPerf") ?? 0)) === 1;
      const weatherCode = Math.round(Number(getDominant("weather") ?? 0));
      const weather = decodeWeather(weatherCode);
      const trackTempC = round1(Number(getDominant("track_temp", new Set(["0"])) ?? 0));
      const airTempC = round1(Number(getDominant("air_temp", new Set(["0"])) ?? 0));
      const fuelSetup = Number(getDominant("fuel_setup", new Set(["10", "10.0"])) ?? 0);
      const tyreCode = Math.round(Number(getDominant("tyre_compound_0", new Set(["-1", "0"])) ?? -1));
      const tyreLabel = tyreCode >= 0 ? decodeCompound(tyreCode) : "";
      const todLabel =
        Number.isFinite(todMin) && todMin < 1440
          ? `${String(Math.floor(todMin / 60)).padStart(2, "0")}:${String(Math.round(todMin % 60)).padStart(2, "0")}`
          : "";

      const { sessionType, confidence, reason } = classifySession({
        ruleSet,
        gameMode,
        sessionLen,
        hasPitWindow,
        maxLapNum,
        fuelSetup,
        fuelMax,
        hasHotlapErs,
        todLabel,
        tyreLabel,
        filenameHint: extractFilenameSessionHint(filename),
      });

      const gameModeLabel =
        (GAME_MODE_MAP[gameMode] ?? `Mode ${gameMode}`) + (eqPerf ? " (Equal Performance)" : "");

      // Build Assists map
      const assists: Record<string, string> = {};
      for (const [col, formatter] of Object.entries(ASSIST_LABELS)) {
        const raw = getDominant(col);
        if (raw !== null) {
          const val = Math.round(Number(raw));
          if (Number.isFinite(val)) {
            assists[PRETTY_ASSIST_NAMES[col] ?? col] = formatter(val);
          }
        }
      }

      // Build Car Setup map with exact unit conversions
      const setup: Record<string, string> = {};
      for (const [col, label, kind] of SETUP_COLS) {
        const raw = getDominant(col, col === "fuel_setup" ? new Set(["10", "10.0"]) : undefined);
        if (raw === null) continue;
        const num = Number(raw);
        if (!Number.isFinite(num)) continue;
        if (kind === "int") setup[label] = `${Math.round(num)}`;
        else if (kind === "pct") setup[label] = `${Math.round(num * 100)}%`;
        else if (kind === "deg") setup[label] = `${(num * RAD_TO_DEG).toFixed(2)}°`;
        else if (kind === "psi") setup[label] = `${(num * PA_TO_PSI).toFixed(1)} PSI`;
        else if (kind === "kg") setup[label] = `${kgToLbs(num).toFixed(1)} lbs`;
      }

      // Build Session & Rules constants
      const sessionRules: Record<string, string> = {
        "Game Mode": gameModeLabel,
        "Session Length": SESSION_LENGTH_MAP[sessionLen] ?? String(sessionLen),
        Weather: weather,
        "Track Temp": `${cToF(trackTempC)} °F`,
        "Air Temp": `${cToF(airTempC)} °F`,
        "Starting Compound": tyreLabel || "Unknown",
        "2026 Regulations": regulationYear === "2026" ? "Yes (Active Aero + Overtake)" : `No (${regulationYear} DRS Era)`,
      };
      const ersLimitRaw = Number(getDominant("ers_harv_limit", new Set(["0"])) ?? 0);
      if (ersLimitRaw > 0) {
        sessionRules["ERS Lap Harvest Limit"] = `${(ersLimitRaw / 1_000_000).toFixed(2)} MJ`;
      }
      const gridRaw = Math.round(Number(getDominant("startGridPosition", new Set(["-1"])) ?? -1));
      if (gridRaw >= 0) sessionRules["Start Grid Position"] = `P${gridRaw + 1}`;

      const constantGroups: Record<string, Record<string, string>> = {
        "Car Setup": setup,
        Assists: assists,
        "Session & Rules": sessionRules,
      };

      // Build Laps, 60 Hz Input/Corner Diagnostics, Adaptive UI Traces, and Full 60 Hz Bundles
      const laps: LapSummary[] = [];
      const traces: LapTraceBundle[] = [];
      const fullLaps60Hz: FullLapTrace60Hz[] = [];
      let bestLapS: number | null = null;
      let bestLapNum = -1;

      for (const acc of lapsMap.values()) {
        const denomLen = Math.max(1, trackLengthM || acc.maxDist);
        const coveragePct = round1(Math.min(100, Math.max(0, ((acc.maxDist - acc.minDist) / denomLen) * 100)));
        const isPartial = coveragePct < 85;
        const lapTimeS = round3(acc.maxTime);

        if (acc.isValid && !isPartial && lapTimeS > 10) {
          if (bestLapS === null || lapTimeS < bestLapS) {
            bestLapS = lapTimeS;
            bestLapNum = acc.lapNum;
          }
        }

        const downsampled = downsampleLapTrace(acc.rawPoints, 650);
        const inputMetrics = computeLapInputMetricsFrom60Hz(acc.full60);
        const corners = isPartial ? [] : detectLapCorners60Hz(acc.full60, denomLen, trackCity);

        laps.push({
          lap_number: acc.lapNum,
          lap_time_s: lapTimeS,
          is_valid: acc.isValid,
          is_partial: isPartial,
          is_best: false,
          coverage_pct: coveragePct,
          compound: acc.compound > 0 ? decodeCompound(acc.compound) : "Unknown",
          tyre_age: acc.tyreAge,
          fuel_start_kg: round2(acc.fuelStart),
          fuel_end_kg: round2(acc.fuelEnd),
          wear_fl_pct: round1(acc.wear[0]),
          wear_fr_pct: round1(acc.wear[1]),
          wear_rl_pct: round1(acc.wear[2]),
          wear_rr_pct: round1(acc.wear[3]),
          max_speed_kph: round1(acc.maxSpeed),
          avg_tyre_temp_c: acc.tempCount > 0 ? round1(acc.tempSum / acc.tempCount) : 0,
          max_tyre_temp_c: round1(acc.maxTemp),
          ers_end_pct: round1(acc.ersEndPct),
          pos_end: acc.posEnd,
          lockup_events: acc.lockupEvents,
          wheelspin_events: acc.wheelspinEvents,
          corner_metrics: corners,
          input_metrics: inputMetrics,
        });

        traces.push({
          lap_number: acc.lapNum,
          points: downsampled,
        });

        fullLaps60Hz.push(acc.full60);
      }

      for (const lap of laps) {
        if (lap.lap_number === bestLapNum) lap.is_best = true;
      }

      // Skip POSITION events in Time Trial
      const filteredEvents =
        sessionType === "TIME TRIAL" ? events.filter((e) => e.category !== "POSITION") : events;

      const recordedAt = extractRecordingTimestamp(filename);

      // Build compact 3-tier Race Engineer Preamble (Imperial units + mm:ss.xxx + meter track markers)
      const preambleLines: string[] = [
        `SESSION: ${this.displayName} | ${regulationYear} Regs | ${carId} @ ${trackCity} (${trackLengthM}m) | ${sessionType}`,
        `Date: ${recordedAt} | Weather: ${weather} (Track ${cToF(trackTempC)}°F / Air ${cToF(airTempC)}°F) | Mode: ${gameModeLabel}`,
        "",
        "[CAR SETUP]",
        ...Object.entries(setup).map(([k, v]) => `  ${k}: ${v}`),
        "",
        "[ASSISTS]",
        ...Object.entries(assists).map(([k, v]) => `  ${k}: ${v}`),
        "",
        "[LAP-BY-LAP SUMMARY]",
        "lap,lap_time,status,pos,compound,fuel_end_lbs,wear_FL/FR/RL/RR,max_mph,avg_temp_F,ers_end,lockups,wheelspin,overlap_ms,coast_ms",
        ...laps.map((l) => {
          const st = l.is_partial ? "PARTIAL" : l.is_valid ? (l.is_best ? "BEST" : "VALID") : "INVALID";
          return `${l.lap_number},${formatLapTime(l.lap_time_s)},${st},${l.pos_end > 0 ? `P${l.pos_end}` : "-"},${l.compound},${kgToLbs(l.fuel_end_kg)}lbs,${l.wear_fl_pct}/${l.wear_fr_pct}/${l.wear_rl_pct}/${l.wear_rr_pct}%,${kphToMph(l.max_speed_kph)}mph,${cToF(l.avg_tyre_temp_c)}F,${l.ers_end_pct}%,${l.lockup_events},${l.wheelspin_events},${l.input_metrics?.pedal_overlap_ms ?? 0}ms,${l.input_metrics?.coast_ms ?? 0}ms`;
        }),
        "",
        "[KEY SESSION EVENTS]",
        ...(filteredEvents.length === 0
          ? ["  No discrete pit stops, penalties, weather shifts, damage, or off-track excursions."]
          : filteredEvents
              .slice(0, 120)
              .map((ev) => `  [Lap ${ev.lap} | ${ev.distance_m}m] [${ev.category}] ${ev.message}`)),
      ];

      if (onProgress) {
        onProgress({ bytesRead: totalBytes, totalBytes, rowsProcessed, stage: "done" });
      }

      const payload: ParsedSessionPayload = {
        sim: "ea_f1",
        game_display_name: this.displayName,
        filename,
        car_id: carId,
        track_raw: trackRaw,
        track_city: trackCity,
        track_length_m: trackLengthM,
        regulation_year: regulationYear,
        session_type: sessionType,
        session_confidence: confidence,
        session_reason: reason,
        game_mode_label: gameModeLabel,
        recorded_at: recordedAt,
        weather,
        track_temp_c: trackTempC,
        air_temp_c: airTempC,
        best_lap_s: bestLapS,
        valid_lap_count: laps.filter((l) => l.is_valid && !l.is_partial).length,
        total_lap_count: laps.length,
        constant_groups: constantGroups,
        assists,
        setup,
        events: filteredEvents,
        preamble_text: preambleLines.join("\n"),
        laps,
        traces,
        trace_resolution: "adaptive_650",
        source_file_size: totalBytes,
      };

      return { payload, fullLaps60Hz };
    };

    const finalize = (): ParsedSessionPayload => finalizeWithFullTraces().payload;

    return { feedLine, finalize, finalizeWithFullTraces };
  }
}

export async function parseSrtStreamWithFullTraces(
  stream: ReadableStream<Uint8Array>,
  filename: string,
  totalBytes: number,
  onProgress?: (p: ParseProgress) => void
): Promise<{ payload: ParsedSessionPayload; fullLaps60Hz: FullLapTrace60Hz[] }> {
  const adapter = new F1SrtAdapter();
  const parser = adapter.parseLines(filename, totalBytes, onProgress);

  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let leftover = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = leftover + decoder.decode(value, { stream: true });
    const lines = chunk.split(/\r?\n/);
    leftover = lines.pop() ?? "";
    for (const line of lines) {
      parser.feedLine(line, line.length + 1);
    }
  }
  const tail = leftover + decoder.decode();
  if (tail.trim()) {
    parser.feedLine(tail, tail.length);
  }

  return parser.finalizeWithFullTraces();
}

export async function parseSrtStream(
  stream: ReadableStream<Uint8Array>,
  filename: string,
  totalBytes: number,
  onProgress?: (p: ParseProgress) => void
): Promise<ParsedSessionPayload> {
  const { payload } = await parseSrtStreamWithFullTraces(stream, filename, totalBytes, onProgress);
  return payload;
}
