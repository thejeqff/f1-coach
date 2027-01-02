import type {
  CornerMetric,
  ExtraChannelMeta,
  FullLapTrace60Hz,
  LapInputMetrics,
  LapSummary,
  LapTraceBundle,
  ParsedSessionPayload,
  RegulationYear,
  SessionCapabilities,
  TelemetryEvent,
  TracePoint,
} from "../shared/types";
import { cToF, formatLapTime, kgToLbs, kphToMph } from "../shared/units";
import type { ParseProgress, TelemetryAdapter } from "./adapter";
import {
  computeInputMetricsFromTracePoints,
  computeLapCoveragePct,
  computeLapInputMetricsFrom60Hz,
  createDynamicChannelDiscovery,
  createEmptyFullLap60Hz,
  detectLapCorners60Hz,
  downsampleLapTrace,
  isPhysicallyPlausibleLapTime,
  isRaceSessionType,
  recordExtraChannelSample,
  round1,
  round2,
  round3,
  selectExtraChannels,
  shouldConsiderExtraChannel,
} from "./analysisCore";

export { computeInputMetricsFromTracePoints, computeLapInputMetricsFrom60Hz };

const PA_TO_PSI = 0.00014503773773;
const RAD_TO_DEG = 180 / Math.PI;
const MS_TO_KPH = 3.6;
const STARTUP_SYNC_WINDOW = 300;
const RAW_SRT_FILENAME_RE = /^F1(\d{4})-(\d{13})\.csv$/i;

export function isF1SrtHeader(cols: Set<string>): boolean {
  if (
    cols.has("tc_lvl") ||
    cols.has("abs_lvl") ||
    cols.has("tyre_tempCore_0") ||
    cols.has("track_grip_status") ||
    cols.has("brake_pad_thick_0")
  ) {
    return false;
  }
  return (
    cols.has("ers_store_energy") ||
    cols.has("ers_store") ||
    cols.has("activeAero_mode") ||
    cols.has("regulations_2026") ||
    cols.has("drs_allowed") ||
    cols.has("ruleSet") ||
    (cols.has("drs") && (cols.has("ers_deploy_mode") || cols.has("ers_deployMode")))
  );
}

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
  5: "Checkered",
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
  ["gear_box_damage", "Gearbox"],
  ["engine_damage", "Engine"],
  ["ice_damage", "ICE"],
  ["mguk_damage", "MGU-K"],
  ["mguh_damage", "MGU-H"],
  ["es_damage", "Energy Store"],
  ["ce_damage", "Control Electronics"],
  ["tc_damage", "Turbocharger"],
];

// Binary fault indicators (F1 UDP m_drsFault / m_ersFault: 0 = OK, 1 = fault).
// These are NOT percentages: any non-zero value means the system is faulted,
// regardless of whether the file stores it as 1, 0.01 (legacy /100 recorder
// scaling) or 1.0.
const FAULT_WATCH: Array<[string, string]> = [
  ["drs_damage", "DRS"],
  ["ers_damage", "ERS"],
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
    const ms = Number(m[2]);
    if (Number.isFinite(ms) && ms > 1_000_000_000_000) {
      return new Date(ms).toISOString();
    }
  }
  return new Date().toISOString();
}

const F1_UDP_SESSION_TYPE_MAP: Record<number, { sessionType: string; label: string }> = {
  1: { sessionType: "FP1", label: "Practice 1" },
  2: { sessionType: "FP2", label: "Practice 2" },
  3: { sessionType: "FP3", label: "Practice 3" },
  4: { sessionType: "FP", label: "Short Practice" },
  5: { sessionType: "Q1", label: "Qualifying 1" },
  6: { sessionType: "Q2", label: "Qualifying 2" },
  7: { sessionType: "Q3", label: "Qualifying 3" },
  8: { sessionType: "Q", label: "Short Qualifying" },
  9: { sessionType: "Q", label: "One-Shot Qualifying" },
  10: { sessionType: "SQ1", label: "Sprint Shootout 1" },
  11: { sessionType: "SQ2", label: "Sprint Shootout 2" },
  12: { sessionType: "SQ3", label: "Sprint Shootout 3" },
  13: { sessionType: "SQ", label: "Short Sprint Shootout" },
  14: { sessionType: "SQ", label: "One-Shot Sprint Shootout" },
  18: { sessionType: "TIME TRIAL", label: "Time Trial" },
};

function classifyRaceVariant(args: {
  sourceLabel: string;
  isSprintWeekend: boolean | null;
  filenameHint: string | null;
  hasPitWindow: boolean;
  gameMode: number;
  maxLapNum: number;
  totalLaps: number;
  sessionLen: number;
  fuelMax: number;
}): { sessionType: string; confidence: "high" | "medium" | "low"; reason: string } {
  const {
    sourceLabel,
    isSprintWeekend,
    filenameHint,
    hasPitWindow,
    gameMode,
    maxLapNum,
    totalLaps,
    sessionLen,
    fuelMax,
  } = args;

  if (filenameHint === "GP" || filenameHint === "SPRINT") {
    return { sessionType: filenameHint, confidence: "high", reason: `${sourceLabel} + filename hint (${filenameHint})` };
  }
  if (isSprintWeekend === true) {
    return {
      sessionType: "SPRINT",
      confidence: "high",
      reason: `${sourceLabel} (Race 1 on Sprint weekend)`,
    };
  }
  if (isSprintWeekend === false) {
    return {
      sessionType: "GP",
      confidence: "high",
      reason: `${sourceLabel} (Grand Prix on standard weekend)`,
    };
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
  if (totalLaps >= 15) {
    return { sessionType: "GP", confidence: "medium", reason: `Scheduled race distance (${totalLaps} laps)` };
  }
  if (sessionLen === 3) return { sessionType: "GP", confidence: "medium", reason: "5-lap Short/Online Race" };
  return { sessionType: "SPRINT", confidence: "medium", reason: "Short no-pit race" };
}

export function classifySession(args: {
  sessionTypeCode?: number;
  isSprintWeekend?: boolean | null;
  filenameYear?: number | null;
  totalLaps?: number;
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
    sessionTypeCode = -1,
    isSprintWeekend = null,
    filenameYear = null,
    totalLaps = 0,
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

  // Priority 1: Explicit EA Sports F1 UDP PacketSessionData.m_sessionType column
  if (sessionTypeCode > 0) {
    const isLegacyF123 =
      (filenameYear !== null && filenameYear <= 2023) ||
      (sessionTypeCode >= 10 && sessionTypeCode <= 12 && ruleSet === 1) ||
      (sessionTypeCode === 13 && (ruleSet === 2 || gameMode === 5));

    if (isLegacyF123) {
      if (sessionTypeCode === 13) {
        return {
          sessionType: "TIME TRIAL",
          confidence: "high",
          reason: "Explicit F1 23 UDP sessionType=13 (Time Trial)",
        };
      }
      if (sessionTypeCode === 11 || sessionTypeCode === 12) {
        if (filenameHint === "SPRINT") {
          return {
            sessionType: "SPRINT",
            confidence: "high",
            reason: `Explicit F1 23 UDP sessionType=${sessionTypeCode} + filename hint (SPRINT)`,
          };
        }
        return {
          sessionType: "GP",
          confidence: "high",
          reason: `Explicit F1 23 UDP sessionType=${sessionTypeCode} (Race ${sessionTypeCode - 9} / Grand Prix)`,
        };
      }
      if (sessionTypeCode === 10) {
        return classifyRaceVariant({
          sourceLabel: "Explicit F1 23 UDP sessionType=10",
          isSprintWeekend,
          filenameHint,
          hasPitWindow,
          gameMode,
          maxLapNum,
          totalLaps,
          sessionLen,
          fuelMax,
        });
      }
    }

    const explicit = F1_UDP_SESSION_TYPE_MAP[sessionTypeCode];
    if (explicit) {
      return {
        sessionType: explicit.sessionType,
        confidence: "high",
        reason: `Explicit F1 UDP sessionType=${sessionTypeCode} (${explicit.label})`,
      };
    }

    if (sessionTypeCode === 16 || sessionTypeCode === 17) {
      if (filenameHint === "SPRINT") {
        return {
          sessionType: "SPRINT",
          confidence: "high",
          reason: `Explicit F1 UDP sessionType=${sessionTypeCode} + filename hint (SPRINT)`,
        };
      }
      return {
        sessionType: "GP",
        confidence: "high",
        reason: `Explicit F1 UDP sessionType=${sessionTypeCode} (Race ${sessionTypeCode - 14} / Grand Prix)`,
      };
    }

    if (sessionTypeCode === 15) {
      return classifyRaceVariant({
        sourceLabel: "Explicit F1 UDP sessionType=15",
        isSprintWeekend,
        filenameHint,
        hasPitWindow,
        gameMode,
        maxLapNum,
        totalLaps,
        sessionLen,
        fuelMax,
      });
    }
  }

  // Priority 2: Legacy SRT CSV fallback (no explicit sessionType column)
  if (ruleSet === 2 || gameMode === 5) {
    return { sessionType: "TIME TRIAL", confidence: "high", reason: "ruleSet=2 / Time Trial mode" };
  }
  if (ruleSet === 1) {
    return classifyRaceVariant({
      sourceLabel: "ruleSet=1",
      isSprintWeekend,
      filenameHint,
      hasPitWindow,
      gameMode,
      maxLapNum,
      totalLaps,
      sessionLen,
      fuelMax,
    });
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
  rowCount: number;
  lastLapTimeHint: number;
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
    let headerCols: string[] = [];
    let regYearCols: Array<{ col: string; year: string }> = [];
    let extraCandidateCols: string[] = [];
    const extraDiscovery = createDynamicChannelDiscovery();
    const extraRawByLap = new Map<number, Record<string, number[]>>();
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
      "sessionType",
      "isSprintWeekend",
      "totalLaps",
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
    let maxGearObserved = 0;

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
    let sawCheckeredFlag = false;
    let finalResultStatus = 0;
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
    const lastFault = new Map<string, boolean>();
    let pctColsAre0To100 = false;
    let tyreWearIs0To100 = false;
    let pedalIs0To100 = false;

    const COL_FALLBACKS: Record<string, string[]> = {
      pit_status: ["pitStatus"],
      pitStopTime: ["pitStopTimer"],
      corner_cut_warnings: ["cornerCuttingWarnings"],
      flags_status: ["fia_flag"],
      front_brake_bias: ["brake_bias"],
    };
    const normalizeSetupPct = (v: number): number => {
      if (v > 1.05) {
        pctColsAre0To100 = true;
        return Math.max(0, Math.min(100, v));
      }
      return Math.max(0, Math.min(100, v * 100));
    };
    const normalizeDamagePct = (v: number): number => {
      if (v > 1.05) {
        pctColsAre0To100 = true;
        return Math.max(0, Math.min(100, v));
      }
      return pctColsAre0To100 ? Math.max(0, Math.min(100, v)) : Math.max(0, Math.min(100, v * 100));
    };
    const getVal = (parts: string[], name: string): string => {
      let idx = colIdx[name];
      if (idx === undefined) {
        const alts = COL_FALLBACKS[name];
        if (alts) {
          for (const alt of alts) {
            if (colIdx[alt] !== undefined) {
              idx = colIdx[alt];
              break;
            }
          }
        }
      }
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
        headerCols = line.split("\t").map((c) => c.trim());
        headerCols.forEach((c, i) => {
          colIdx[c] = i;
          const rm = /^regulations_(20\d{2})$/i.exec(c);
          if (rm) {
            regYearCols.push({ col: c, year: rm[1] });
            if (!allCounters.has(c)) {
              allCounters.set(c, new ModeCounter());
              postSyncCounters.set(c, new ModeCounter());
              trackCols.push(c);
            }
          } else if (shouldConsiderExtraChannel(c)) {
            extraCandidateCols.push(c);
          }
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

      // Discover unseen future-game columns (e.g., F1 27+ channels)
      if (extraCandidateCols.length > 0) {
        let lapExtra = extraRawByLap.get(lapNum);
        if (!lapExtra) {
          lapExtra = {};
          extraRawByLap.set(lapNum, lapExtra);
        }
        for (const col of extraCandidateCols) {
          const raw = getVal(parts, col);
          if (!raw) continue;
          const nv = Number(raw);
          if (!Number.isFinite(nv)) continue;
          recordExtraChannelSample(extraDiscovery, col, nv, raw, false);
          if (extraDiscovery.candidates.size <= 16) {
            let arr = lapExtra[col];
            if (!arr) {
              arr = [];
              lapExtra[col] = arr;
            }
            arr.push(round3(nv));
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
      const lastLapTime = getNum(parts, "last_lap_time", getNum(parts, "lastLapTime", 0));
      const lapInvalid = getNum(parts, "lap_time_invalid", 0) > 0;

      const vx = getNum(parts, "velocity_X", 0);
      const vy = getNum(parts, "velocity_Y", 0);
      const vz = getNum(parts, "velocity_Z", 0);
      const speedKph = Math.hypot(vx, vy, vz) * MS_TO_KPH;

      const thrRaw = getNum(parts, "throttle", 0);
      const brkRaw = getNum(parts, "brake", 0);
      if (thrRaw > 1.05 || brkRaw > 1.05) pedalIs0To100 = true;
      const throttle = Math.max(0, Math.min(1, pedalIs0To100 ? thrRaw / 100 : thrRaw));
      const brake = Math.max(0, Math.min(1, pedalIs0To100 ? brkRaw / 100 : brkRaw));
      const steering = getNum(parts, "steering", 0);
      const gear = Math.round(getNum(parts, "gear", 0));
      if (gear > maxGearObserved && gear <= 10) maxGearObserved = gear;
      const rpm = Math.round(getNum(parts, "rpm", 0));
      const ersStorePct = Math.max(0, Math.min(100, (getNum(parts, "ers_store", 0) / 4_000_000) * 100));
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
      const rw0 = getNum(parts, "tyre_wear_0", 0);
      const rw1 = getNum(parts, "tyre_wear_1", 0);
      const rw2 = getNum(parts, "tyre_wear_2", 0);
      const rw3 = getNum(parts, "tyre_wear_3", 0);
      if (Math.max(rw0, rw1, rw2, rw3) > 1.05) tyreWearIs0To100 = true;
      const w0 = Math.max(0, Math.min(100, tyreWearIs0To100 ? rw0 : rw0 * 100));
      const w1 = Math.max(0, Math.min(100, tyreWearIs0To100 ? rw1 : rw1 * 100));
      const w2 = Math.max(0, Math.min(100, tyreWearIs0To100 ? rw2 : rw2 * 100));
      const w3 = Math.max(0, Math.min(100, tyreWearIs0To100 ? rw3 : rw3 * 100));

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
          rowCount: 0,
          lastLapTimeHint: 0,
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

      if (acc.maxTime > 10 && lapTime < 3) {
        if (acc.rowCount <= 5 && acc.maxTime > 15) {
          // Leading stale pre-reset frames from previous lap: reset accumulator for this lap
          acc.maxTime = lapTime;
          acc.minDist = lapDist;
          acc.maxDist = lapDist;
          acc.isValid = !lapInvalid;
          acc.fuelStart = fuel;
          acc.maxSpeed = speedKph;
          acc.tempSum = 0;
          acc.tempCount = 0;
          acc.maxTemp = 0;
          acc.lockupEvents = 0;
          acc.wheelspinEvents = 0;
          acc.lastLockupRow = -100;
          acc.lastSpinRow = -100;
          acc.rowCount = 0;
          acc.rawPoints = [];
          acc.full60 = createEmptyFullLap60Hz(lapNum);
        } else {
          // Trailing early timer-reset frame at end of lap: ignore
          return;
        }
      }
      if (acc.rowCount < 20 && lastLapTime > 0 && lastLapTime < 3600 && acc.lastLapTimeHint <= 0) {
        acc.lastLapTimeHint = lastLapTime;
      }
      acc.rowCount++;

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
      if (flag === 5) sawCheckeredFlag = true;
      if (prevFlag !== null && flag !== prevFlag) {
        pushEvent("FLAG", `Track Flag: ${FLAG_MAP[prevFlag] ?? prevFlag} -> ${FLAG_MAP[flag] ?? flag}`);
      }
      prevFlag = flag;

      if (colIdx["resultStatus"] !== undefined) {
        const resStatus = Math.round(getNum(parts, "resultStatus", 0));
        if (resStatus === 3) sawCheckeredFlag = true;
        if (resStatus >= 3) finalResultStatus = resStatus;
      }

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

      // Latch 0..100 percentage format from setup/bias columns on every valid
      // row (including during STARTUP_SYNC_WINDOW) before interpreting damage.
      if (
        !pctColsAre0To100 &&
        (getNum(parts, "front_brake_bias", 0) > 1.05 ||
          getNum(parts, "diff_onThrottle_setup", 0) > 1.05 ||
          getNum(parts, "brake_press_setup", 0) > 1.05 ||
          getNum(parts, "brake_bias_setup", 0) > 1.05)
      ) {
        pctColsAre0To100 = true;
      }

      if (validRows > STARTUP_SYNC_WINDOW) {
        const bb = normalizeSetupPct(getNum(parts, "front_brake_bias", 0));
        if (bb > 0) {
          if (prevBrakeBias !== null && Math.abs(bb - prevBrakeBias) >= 0.5) {
            pushEvent("SETUP", `Brake Bias adjusted: ${Math.round(prevBrakeBias)}% -> ${Math.round(bb)}%`);
          }
          prevBrakeBias = bb;
        }
        const diffOn = normalizeSetupPct(getNum(parts, "diff_onThrottle_setup", 0));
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

      // Damage spikes & pit-stop repairs (values are % of component damage, 0-100)
      for (const [col, label] of DAMAGE_WATCH) {
        const pct = round1(normalizeDamagePct(getNum(parts, col, 0)));
        const prev = lastDamagePct.get(col);
        if (prev === undefined) {
          lastDamagePct.set(col, pct);
        } else {
          const delta = pct - prev;
          if (delta >= 1.0) {
            const destroyed = pct >= 99.5 ? " (destroyed)" : "";
            pushEvent("DAMAGE", `${label} damage: ${Math.round(prev)}% -> ${Math.round(pct)}%${destroyed}`);
            lastDamagePct.set(col, pct);
          } else if (delta <= -5.0) {
            pushEvent("REPAIR", `${label} repaired: ${Math.round(prev)}% -> ${Math.round(pct)}%`);
            lastDamagePct.set(col, pct);
          }
        }
      }

      // Binary system faults (DRS / ERS): on/off, never a percentage
      for (const [col, label] of FAULT_WATCH) {
        const faulted = getNum(parts, col, 0) > 0;
        const prev = lastFault.get(col);
        if (prev === undefined) {
          lastFault.set(col, faulted);
          if (faulted) pushEvent("DAMAGE", `${label} FAULT active (system unavailable)`);
        } else if (faulted !== prev) {
          pushEvent(
            faulted ? "DAMAGE" : "REPAIR",
            faulted ? `${label} FAULT (system unavailable)` : `${label} fault cleared`
          );
          lastFault.set(col, faulted);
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

      const fnMatch = RAW_SRT_FILENAME_RE.exec(filename);
      const filenameYear = fnMatch ? fnMatch[1] : null;
      const carUpper = carId.toUpperCase();
      let regulationYear: RegulationYear = "2025";

      // Dynamically honor any regulations_20XX column (e.g., regulations_2026, regulations_2027)
      let matchedRegColYear: string | null = null;
      for (const rc of regYearCols.sort((a, b) => Number(b.year) - Number(a.year))) {
        const rv = Math.round(Number(getDominant(rc.col, new Set(["-1"])) ?? 0));
        if (rv === 1) {
          matchedRegColYear = rc.year;
          break;
        }
      }
      const carYearMatch = /(?:'|\s)(2[4-9]|[3-9]\d)\b/.exec(carUpper);

      if (matchedRegColYear) {
        regulationYear = matchedRegColYear;
      } else if (carYearMatch) {
        regulationYear = `20${carYearMatch[1]}`;
      } else if (carUpper.includes("APXGP")) {
        regulationYear = "2024";
      } else if (filenameYear && Number(filenameYear) >= 2027) {
        regulationYear = filenameYear;
      } else if (filenameYear && Number(filenameYear) === 2024) {
        regulationYear = "2024";
      }

      const gameDisplayName =
        filenameYear && Number(filenameYear) >= 2027
          ? `EA Sports F1 ${filenameYear.slice(2)} (SRT)`
          : filenameYear && Number(filenameYear) === 2024
            ? "EA Sports F1 24 (SRT)"
            : this.displayName;

      const gameMode = Math.round(Number(getDominant("gameMode", new Set(["0"])) ?? 0));
      const ruleSet = Math.round(Number(getDominant("ruleSet", new Set(["-1"])) ?? -1));
      const sessionLen = Math.round(Number(getDominant("sessionLength") ?? 0));
      const rawSessionTypeStr = getDominant("sessionType", new Set(["0", "-1"]));
      const rawSessionTypeNum = rawSessionTypeStr !== null ? Math.round(Number(rawSessionTypeStr)) : -1;
      const sessionTypeCode = Number.isFinite(rawSessionTypeNum) && rawSessionTypeNum > 0 ? rawSessionTypeNum : -1;
      const rawSprintWkndStr = getDominant("isSprintWeekend", new Set(["-1"]));
      const isSprintWeekend: boolean | null =
        rawSprintWkndStr === "1" ? true : rawSprintWkndStr === "0" ? false : null;
      const totalLaps = Math.round(Number(getDominant("totalLaps", new Set(["0"])) ?? 0));
      const filenameYearNum = filenameYear ? Number.parseInt(filenameYear, 10) : null;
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
        sessionTypeCode,
        isSprintWeekend,
        filenameYear: Number.isFinite(filenameYearNum ?? NaN) ? filenameYearNum : null,
        totalLaps,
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
        else if (kind === "pct") setup[label] = `${Math.round(normalizeSetupPct(num))}%`;
        else if (kind === "deg") setup[label] = `${(num * RAD_TO_DEG).toFixed(2)}°`;
        else if (kind === "psi") setup[label] = `${(num * PA_TO_PSI).toFixed(1)} PSI`;
        else if (kind === "kg") setup[label] = `${kgToLbs(num).toFixed(1)} lbs`;
      }

      const discovered = selectExtraChannels(extraDiscovery, 8);
      const extraMeta: ExtraChannelMeta[] = discovered.dynamic;
      const regYearNum = Number.parseInt(regulationYear, 10);

      // Build Session & Rules constants
      const sessionRules: Record<string, string> = {
        "Game Mode": gameModeLabel,
        "Session Length": SESSION_LENGTH_MAP[sessionLen] ?? String(sessionLen),
        Weather: weather,
        "Track Temp": `${cToF(trackTempC)} °F`,
        "Air Temp": `${cToF(airTempC)} °F`,
        "Starting Compound": tyreLabel || "Unknown",
        "Regulations":
          Number.isFinite(regYearNum) && regYearNum >= 2026
            ? `${regulationYear} (Active Aero + Overtake)`
            : `${regulationYear} DRS Era`,
      };
      const ersLimitRaw = Number(getDominant("ers_harv_limit", new Set(["0"])) ?? 0);
      if (ersLimitRaw > 0) {
        sessionRules["ERS Lap Harvest Limit"] = `${(ersLimitRaw / 1_000_000).toFixed(2)} MJ`;
      }
      const gridRaw = Math.round(Number(getDominant("startGridPosition", new Set(["-1"])) ?? -1));
      if (gridRaw >= 0) sessionRules["Start Grid Position"] = `P${gridRaw + 1}`;

      const isRace =
        isRaceSessionType(sessionType) ||
        (sessionTypeCode >= 15 && sessionTypeCode <= 17);
      let completionStatus: string;
      if (!isRace) {
        completionStatus = sawCheckeredFlag
          ? `Non-Race Session (${sessionType}) — Session Ended (Checkered Flag Observed)`
          : `Non-Race Session (${sessionType})`;
      } else if (finalResultStatus === 5) {
        completionStatus = "Disqualified (DSQ) — Did NOT Finish Classified";
      } else if (finalResultStatus === 4) {
        completionStatus = "Did Not Finish (DNF)";
      } else if (finalResultStatus === 7) {
        completionStatus = "Retired";
      } else if (finalResultStatus === 6) {
        completionStatus = "Not Classified";
      } else if (sawCheckeredFlag) {
        completionStatus = "Race Finished (Checkered Flag Observed)";
      } else {
        completionStatus =
          "Unconfirmed / Likely Incomplete — No Checkered Flag Observed (verify with driver)";
      }
      if (colIdx["flags_status"] !== undefined || colIdx["fia_flag"] !== undefined) {
        sessionRules["Checkered Flag"] = sawCheckeredFlag ? "Observed" : "Not Observed";
      }
      sessionRules["Completion Status"] = completionStatus;

      const constantGroups: Record<string, Record<string, string>> = {
        "Car Setup": setup,
        Assists: assists,
        "Session & Rules": sessionRules,
      };
      if (Object.keys(discovered.constants).length > 0) {
        constantGroups["Auto-Discovered Parameters"] = discovered.constants;
      }

      const hasCol = (name: string) => colIdx[name] !== undefined;
      const capabilities: SessionCapabilities = {
        has_ers: hasCol("ers_store") || hasCol("ers_deployMode"),
        has_aero_drs: hasCol("activeAero_mode") || hasCol("drs"),
        has_overtake: hasCol("overtake") || (Number.isFinite(regYearNum) && regYearNum >= 2026),
        has_abs_tc_channels: false,
        has_clutch: false,
        has_handbrake: false,
        has_tyre_temps: hasCol("tyre_temp_0"),
        has_tyre_pressures: false,
        has_tyre_wear: hasCol("tyre_wear_0"),
        has_brake_temps: false,
        has_suspension: false,
        has_slip: hasCol("wheel_slip_ratio_0"),
        has_terrain: hasCol("terrain_0"),
        has_fuel: hasCol("fuel"),
        fuel_unit: "kg",
        has_gps: hasCol("world_position_X") && hasCol("world_position_Y"),
        has_elevation: false,
        has_yaw: false,
        max_gear: Math.max(8, maxGearObserved),
        ...(extraMeta.length > 0 ? { extra_channels: extraMeta } : {}),
      };

      const surfaceType =
        weather.includes("Rain") || weather === "Storm" ? "wet_tarmac" : "tarmac";

      // Build Laps, 60 Hz Input/Corner Diagnostics, Adaptive UI Traces, and Full 60 Hz Bundles
      const laps: LapSummary[] = [];
      const traces: LapTraceBundle[] = [];
      const fullLaps60Hz: FullLapTrace60Hz[] = [];
      let bestLapS: number | null = null;
      let bestLapNum = -1;

      const accList = [...lapsMap.values()];
      for (let accIdx = 0; accIdx < accList.length; accIdx++) {
        const acc = accList[accIdx];
        const denomLen = Math.max(1, trackLengthM || acc.maxDist);
        const coveragePct = computeLapCoveragePct(acc.full60.d, denomLen);
        let lapTimeS = round3(acc.maxTime);
        if (accIdx + 1 < accList.length && acc.maxTime > 10) {
          const hint = accList[accIdx + 1].lastLapTimeHint;
          if (hint > 0 && hint < 3600 && Math.abs(hint - acc.maxTime) <= 3.0) {
            lapTimeS = round3(hint);
          }
        }
        const plausibleTime =
          denomLen <= 500 || isPhysicallyPlausibleLapTime(lapTimeS, denomLen, "ea_f1");
        const isPartial = coveragePct < 95 || !plausibleTime;

        if (acc.isValid && !isPartial && lapTimeS > 10) {
          if (bestLapS === null || lapTimeS < bestLapS) {
            bestLapS = lapTimeS;
            bestLapNum = acc.lapNum;
          }
        }

        // Attach auto-discovered extra channels to full60 and sparse TracePoints
        const lapExtra = extraRawByLap.get(acc.lapNum);
        if (extraMeta.length > 0 && lapExtra) {
          const pickedExtras: Record<string, number[]> = {};
          for (const ec of extraMeta) {
            const arr = lapExtra[ec.key];
            if (arr && arr.length === acc.full60.sample_count) {
              pickedExtras[ec.key] = arr;
            }
          }
          if (Object.keys(pickedExtras).length > 0) {
            acc.full60.extra_channels = pickedExtras;
            acc.full60.version = 2;
            acc.full60.sample_rate_hz = 60;
            // Sample matching extra values onto rawPoints by nearest distance
            for (const pt of acc.rawPoints) {
              let bestIdx = 0;
              let bestDiff = Infinity;
              const dArr = acc.full60.d;
              for (let k = 0; k < dArr.length; k++) {
                const df = Math.abs(dArr[k] - pt.d);
                if (df < bestDiff) {
                  bestDiff = df;
                  bestIdx = k;
                } else if (dArr[k] > pt.d) {
                  break;
                }
              }
              const exObj: Record<string, number> = {};
              for (const [ek, earr] of Object.entries(pickedExtras)) {
                exObj[ek] = earr[bestIdx] ?? 0;
              }
              pt.extra = exObj;
            }
          }
        }

        const downsampled = downsampleLapTrace(acc.rawPoints, 650);
        const inputMetrics = computeLapInputMetricsFrom60Hz(acc.full60);
        const corners = isPartial
          ? []
          : detectLapCorners60Hz(acc.full60, denomLen, trackCity, {
              discipline: "formula",
              capabilities,
            });

        laps.push({
          lap_number: acc.lapNum,
          lap_time_s: lapTimeS,
          is_valid: acc.isValid && !isPartial,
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
        `SESSION: ${gameDisplayName} | ${regulationYear} Regs | ${carId} @ ${trackCity} (${trackLengthM}m) | ${sessionType}`,
        `Date: ${recordedAt} | Weather: ${weather} (Track ${cToF(trackTempC)}°F / Air ${cToF(airTempC)}°F) | Mode: ${gameModeLabel}`,
        `Completion Status: ${completionStatus}`,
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
          const st = l.is_partial ? "INCOMPLETE" : l.is_valid ? (l.is_best ? "BEST" : "VALID") : "INVALID";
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
        game_display_name: gameDisplayName,
        filename,
        car_id: carId,
        track_raw: trackRaw,
        track_city: trackCity,
        track_length_m: trackLengthM,
        regulation_year: regulationYear,
        discipline: "formula",
        car_class: `F1 ${regulationYear}`,
        session_format: "circuit",
        surface_type: surfaceType,
        sample_rate_hz: 60,
        capabilities,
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
