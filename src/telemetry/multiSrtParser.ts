import {
  decodeAccCar,
  getKnownTrackLengthM,
  normalizeTrackName,
} from "../shared/disciplineReferenceData";
import type {
  FullLapTrace60Hz,
  LapSummary,
  LapTraceBundle,
  ParsedSessionPayload,
  RacingDiscipline,
  SessionCapabilities,
  SurfaceType,
  TelemetryEvent,
  TracePoint,
} from "../shared/types";
import { round1, round2, round3 } from "./analysisCore";
import {
  ACC_MIN_LAP_COVERAGE_PCT,
  buildSessionPreamble,
  computeLapCoveragePct,
  computeLapDisciplineMetrics,
  computeLapInputMetricsFrom60Hz,
  computeMedianDt,
  createDynamicChannelDiscovery,
  createEmptyFullLapTrace,
  detectLapCorners60Hz,
  downsampleLapTrace,
  extractSessionTypeHintFromText,
  formatDurationHuman,
  inferDisciplineFromTelemetry,
  isPhysicallyPlausibleLapTime,
  isRaceSessionType,
  reconstructTrackMapXY,
  recordExtraChannelSample,
  selectExtraChannels,
  shouldConsiderExtraChannel,
} from "./analysisCore";
import { isF1SrtHeader } from "./srtParser";
import type {
  ParseOutput,
  ParseProgress,
  TelemetryFileAdapter,
  TelemetryFileInput,
  TelemetryFileProbe,
} from "./adapter";

const PA_TO_PSI = 0.00014503773773;
const BAR_TO_PSI = 14.503773773;
const RAD_TO_DEG = 180 / Math.PI;
const MS_TO_KPH = 3.6;

const PREFIX_SIM_MAP: Record<string, { sim: string; display: string }> = {
  ACC: { sim: "acc", display: "Assetto Corsa Competizione (SRT)" },
  AC: { sim: "ac", display: "Assetto Corsa (SRT)" },
  ACE: { sim: "ace", display: "Assetto Corsa EVO (SRT)" },
  AMS2: { sim: "ams2", display: "Automobilista 2 (SRT)" },
  PCARS2: { sim: "pc2", display: "Project CARS 2 (SRT)" },
  PC2: { sim: "pc2", display: "Project CARS 2 (SRT)" },
  PCARS: { sim: "pcars", display: "Project CARS (SRT)" },
  MOTOGP18: { sim: "motogp18", display: "MotoGP 18 (SRT)" },
};

const SRT_FILENAME_RE = /^([A-Za-z0-9]+)-(\d{13})\.csv$/i;

const RAIN_LABELS: Record<number, string> = {
  0: "Dry",
  1: "Drizzle",
  2: "Light Rain",
  3: "Medium Rain",
  4: "Heavy Rain",
  5: "Monsoon",
};

const GRIP_LABELS: Record<number, string> = {
  0: "Green",
  1: "Fast",
  2: "Optimum",
  3: "Greasy",
  4: "Damp",
  5: "Wet",
  6: "Flooded",
};

const GAME_MODE_MAP: Record<number, string> = {
  0: "Practice",
  1: "Qualifying",
  2: "Race",
  3: "Hotlap",
  4: "Time Attack",
  5: "Drift",
  6: "Drag",
  7: "Hotstint",
  8: "Hotlap Superpole",
};

const ACC_PAD_LABELS: Record<number, string> = {
  0: "Pad 1 (Sprint)",
  1: "Pad 2 (Endurance)",
  2: "Pad 3 (Wet/Low-Temp)",
  3: "Pad 4",
};

const ACC_FLAG_LABELS: Record<number, string> = {
  0: "None",
  1: "Blue flag",
  2: "Yellow flag",
  3: "Black flag (Disqualified)",
  4: "White flag (final lap)",
  5: "Checkered flag waved",
  6: "Penalty flag",
  7: "Green flag",
  8: "Mechanical (orange/black) flag",
};

const ACC_PENALTY_LABELS: Record<number, string> = {
  1: "Drive-Through (Track Cutting)",
  2: "Stop & Go 10s (Track Cutting)",
  3: "Stop & Go 20s (Track Cutting)",
  4: "Stop & Go 30s (Track Cutting)",
  5: "Disqualified (Track Cutting)",
  6: "Best Lap Removed (Track Cutting)",
  7: "Drive-Through (Pit Speeding)",
  8: "Stop & Go 10s (Pit Speeding)",
  9: "Stop & Go 20s (Pit Speeding)",
  10: "Stop & Go 30s (Pit Speeding)",
  11: "Disqualified (Pit Speeding)",
  12: "Best Lap Removed (Pit Speeding)",
  13: "Disqualified (Ignored Mandatory Pit Stop)",
  14: "Post-Race Time Penalty",
  15: "Disqualified (Trolling)",
  16: "Disqualified (Pit Entry Violation)",
  17: "Disqualified (Pit Exit Violation)",
  18: "Disqualified (Wrong Way)",
  19: "Drive-Through (Ignored Driver Stint)",
  20: "Disqualified (Ignored Driver Stint)",
  21: "Disqualified (Exceeded Driver Stint Limit)",
  22: "Disqualified (Pit Speeding / Rule Violation)",
};

const ACC_RACE_ONLY_PENALTIES = new Set([1, 2, 3, 4, 7, 8, 9, 10, 13, 14, 19, 20, 21]);
const ACC_DSQ_PENALTIES = new Set([5, 11, 13, 15, 16, 17, 18, 20, 21, 22]);

export interface AccSessionClassificationInput {
  isAcc: boolean;
  sim: string;
  filename: string;
  gameModeCode: number;
  gameModeRawStr: string;
  sawRaceStartFlag: boolean;
  hadRaceOnlyPenalty: boolean;
  mandatoryPitFlippedToDone: boolean;
  missingPitsDecremented: boolean;
  rollingStartDetected: boolean;
  sawGreenStartFlag: boolean;
  midLapPosGains: number;
  pitLaneVisits: number;
  maxMissingPits: number;
  pitWindowConfigured: boolean;
  refueledMidSession: boolean;
  totalDrivingTimeS: number;
  lapCount: number;
  maxPos: number;
  hasFuelPositive: boolean;
  firstLapStartFuel: number;
  allLapsSameStartFuel: boolean;
  lap1StartSpeed: number;
  networkGame: number;
  penaltiesEnabled: number;
}

export interface AccSessionClassificationResult {
  sessionType: string;
  gameModeLabel: string;
  confidence: "high" | "medium" | "low";
  reason: string;
}

export function classifyAccSrtSession(
  signals: AccSessionClassificationInput
): AccSessionClassificationResult {
  const filenameHint = extractSessionTypeHintFromText(signals.filename, signals.sim);
  const canClassifyAsSprint =
    signals.pitWindowConfigured &&
    signals.maxMissingPits <= 1 &&
    !signals.refueledMidSession &&
    signals.totalDrivingTimeS <= 4500;

  // Priority 1: Explicit session column
  if (signals.gameModeCode >= 0) {
    const rawLabel = GAME_MODE_MAP[signals.gameModeCode] ?? "Practice";
    if (rawLabel === "Qualifying") {
      return { sessionType: "QUALIFYING", gameModeLabel: rawLabel, confidence: "high", reason: `Explicit session column (gameMode=${signals.gameModeCode}: ${rawLabel})` };
    }
    if (rawLabel === "Hotlap Superpole") {
      return { sessionType: "SUPERPOLE", gameModeLabel: rawLabel, confidence: "high", reason: `Explicit session column (gameMode=${signals.gameModeCode}: ${rawLabel})` };
    }
    if (rawLabel === "Race") {
      if (signals.isAcc && (filenameHint?.sessionType === "SPRINT" || canClassifyAsSprint)) {
        const basis = filenameHint?.sessionType === "SPRINT"
          ? `filename hint "${filenameHint.matchedToken}"`
          : "configured pit window, <=1 mandatory pit, no refueling";
        return {
          sessionType: "SPRINT",
          gameModeLabel: "Sprint",
          confidence: "high",
          reason: `Explicit race session refined to Sprint (${basis})`,
        };
      }
      return { sessionType: "RACE", gameModeLabel: rawLabel, confidence: "high", reason: `Explicit session column (gameMode=${signals.gameModeCode}: ${rawLabel})` };
    }
    if (rawLabel === "Hotlap") {
      return { sessionType: signals.isAcc ? "HOTLAP" : "TIME TRIAL", gameModeLabel: rawLabel, confidence: "high", reason: `Explicit session column (gameMode=${signals.gameModeCode}: ${rawLabel})` };
    }
    if (rawLabel === "Time Attack") {
      return { sessionType: "TIME ATTACK", gameModeLabel: rawLabel, confidence: "high", reason: `Explicit session column (gameMode=${signals.gameModeCode}: ${rawLabel})` };
    }
    if (rawLabel === "Hotstint") {
      return { sessionType: "HOTSTINT", gameModeLabel: rawLabel, confidence: "high", reason: `Explicit session column (gameMode=${signals.gameModeCode}: ${rawLabel})` };
    }
    return { sessionType: "PRACTICE", gameModeLabel: rawLabel, confidence: "high", reason: `Explicit session column (gameMode=${signals.gameModeCode}: ${rawLabel})` };
  }

  if (signals.gameModeRawStr) {
    const colHint = extractSessionTypeHintFromText(signals.gameModeRawStr, signals.sim);
    if (colHint) {
      if (signals.isAcc && colHint.sessionType === "RACE" && (filenameHint?.sessionType === "SPRINT" || canClassifyAsSprint)) {
        return {
          sessionType: "SPRINT",
          gameModeLabel: "Sprint",
          confidence: "high",
          reason: `Explicit session column ("${signals.gameModeRawStr}") refined to Sprint`,
        };
      }
      return {
        sessionType: colHint.sessionType,
        gameModeLabel: colHint.gameModeLabel,
        confidence: "high",
        reason: `Explicit session column ("${signals.gameModeRawStr}")`,
      };
    }
  }

  // Priority 2: Filename hint
  if (filenameHint) {
    return {
      sessionType: filenameHint.sessionType,
      gameModeLabel: filenameHint.gameModeLabel,
      confidence: "high",
      reason: `Filename hint ("${filenameHint.matchedToken}")`,
    };
  }

  // Priority 3: ACC telemetry-based inference
  if (signals.isAcc) {
    const definitive: string[] = [];
    if (signals.sawRaceStartFlag) definitive.push("lapFlag=1 race-start segment");
    if (signals.hadRaceOnlyPenalty) definitive.push("race-only penalty");
    if (signals.mandatoryPitFlippedToDone) definitive.push("mandatory pit stop completed");
    if (signals.missingPitsDecremented) definitive.push("missing_pits decremented");

    const strong: string[] = [];
    if (signals.rollingStartDetected) strong.push("rolling/formation start");
    if (signals.sawGreenStartFlag) strong.push("green flag at Lap 1 start");
    if (signals.midLapPosGains >= 2 || (signals.midLapPosGains >= 1 && signals.networkGame !== 1)) {
      strong.push(`${signals.midLapPosGains} mid-lap overtake(s)`);
    }
    if (signals.pitLaneVisits >= 1) strong.push(`${signals.pitLaneVisits} pit lane visit(s)`);

    const hadValidMissingPits = signals.maxMissingPits >= 1 && signals.maxMissingPits < 200;
    if (
      hadValidMissingPits &&
      (definitive.length > 0 ||
        strong.length > 0 ||
        signals.lapCount === 1 ||
        (signals.lap1StartSpeed > 0 && signals.lap1StartSpeed < 140))
    ) {
      strong.push(`missing_pits=${signals.maxMissingPits}`);
    }

    if (definitive.length > 0 || strong.length > 0) {
      const evidence = [...definitive, ...strong].join(", ");
      const confidence: "high" | "medium" =
        definitive.length > 0 || strong.length >= 2 ? "high" : "medium";
      if (canClassifyAsSprint) {
        return {
          sessionType: "SPRINT",
          gameModeLabel: "Sprint",
          confidence,
          reason: `Inferred Sprint (${evidence}; active pit window, <=1 mandatory pit, no refueling)`,
        };
      }
      return {
        sessionType: "RACE",
        gameModeLabel: "Race",
        confidence,
        reason: `Inferred Race (${evidence})`,
      };
    }

    // Non-race: Hotlap vs Qualifying vs Practice
    if (
      signals.lapCount >= 2 &&
      signals.maxPos <= 1 &&
      signals.hasFuelPositive &&
      signals.allLapsSameStartFuel
    ) {
      return {
        sessionType: "HOTLAP",
        gameModeLabel: "Hotlap",
        confidence: "medium",
        reason: "Inferred Hotlap (solo run with constant resetting lap start fuel)",
      };
    }

    if (
      signals.maxPos > 1 &&
      signals.lapCount <= 10 &&
      signals.totalDrivingTimeS <= 1500 &&
      signals.hasFuelPositive &&
      signals.firstLapStartFuel > 0 &&
      signals.firstLapStartFuel <= 32 &&
      !signals.refueledMidSession &&
      signals.penaltiesEnabled !== 0
    ) {
      return {
        sessionType: "QUALIFYING",
        gameModeLabel: "Qualifying",
        confidence: "medium",
        reason: `Inferred Qualifying (multi-car short run, ${signals.lapCount} laps, ${round1(signals.firstLapStartFuel)} L start fuel, no race-start or overtake signals)`,
      };
    }

    if (signals.maxPos > 1 && signals.lapCount <= 10 && signals.totalDrivingTimeS <= 1500) {
      return {
        sessionType: "PRACTICE",
        gameModeLabel: "Practice",
        confidence: "low",
        reason: "Inferred Practice (ACC SRT CSV has no session-type column; multi-car short run on >32 L fuel could also be Qualifying — edit session type if needed)",
      };
    }

    return {
      sessionType: "PRACTICE",
      gameModeLabel: "Practice",
      confidence: "medium",
      reason: "Inferred Practice (solo / long / default-fuel stint with no race-start or overtake signals)",
    };
  }

  // Non-ACC multi-SRT fallback
  if (signals.sawRaceStartFlag || signals.rollingStartDetected || signals.midLapPosGains >= 2) {
    return {
      sessionType: "RACE",
      gameModeLabel: "Race",
      confidence: "medium",
      reason: "Inferred Race from telemetry start/position signals (no explicit session column)",
    };
  }

  return {
    sessionType: "PRACTICE",
    gameModeLabel: "Practice",
    confidence: "low",
    reason: "No explicit session column or filename hint (defaulted to Practice)",
  };
}

function detectSimFromFile(filename: string, headerCols: Set<string>): {
  sim: string;
  display: string;
  recordedAt: string;
  regYear: string;
} {
  let recordedAt = new Date().toISOString();
  let prefix = "";
  const m = filename.match(SRT_FILENAME_RE);
  if (m) {
    prefix = m[1].toUpperCase();
    const epochMs = Number(m[2]);
    if (Number.isFinite(epochMs) && epochMs > 1_000_000_000_000) {
      recordedAt = new Date(epochMs).toISOString();
    }
  } else {
    const leadMatch = filename.match(/^([A-Za-z0-9]+)/);
    if (leadMatch) prefix = leadMatch[1].toUpperCase();
  }

  const isAccCols =
    headerCols.has("tc_lvl") ||
    headerCols.has("abs_lvl") ||
    headerCols.has("tyre_tempCore_0") ||
    headerCols.has("track_grip_status") ||
    headerCols.has("brake_pad_thick_0");

  let sim = "srt_other";
  let display = prefix ? `${prefix} (SRT)` : "Sim Racing Telemetry";

  if (prefix && PREFIX_SIM_MAP[prefix]) {
    sim = PREFIX_SIM_MAP[prefix].sim;
    display = PREFIX_SIM_MAP[prefix].display;
  } else if (isAccCols) {
    sim = "acc";
    display = "Assetto Corsa Competizione (SRT)";
  } else if (prefix) {
    sim = prefix.toLowerCase();
  }

  return { sim, display, recordedAt, regYear: "" };
}

interface RawSrtRow {
  d: number;
  t: number;
  lastLapTime: number;
  spd: number;
  thr: number;
  brk: number;
  cltRaw: number;
  str: number;
  hb: number;
  g: number;
  rpm: number;
  gxRaw: number;
  gy: number;
  gz: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  abs: number;
  tc: number;
  fuel: number;
  kerbVibr: number;
  tyreP: [number, number, number, number];
  tyreT: [number, number, number, number];
  tyreW: [number, number, number, number];
  brakeT: [number, number, number, number];
  susp: [number, number, number, number];
  slip: [number, number, number, number];
  slipAngle: [number, number, number, number];
  terrain: [number, number, number, number];
  compoundCode: number;
  tyreAge: number;
  pos: number;
  pitStatus: number;
  lapFlag: number;
  invalid: boolean;
  extra: Record<string, number>;
}

interface LapBucket {
  rawLap: number;
  rows: RawSrtRow[];
  maxT: number;
}

function medianOf(vals: number[]): number {
  if (vals.length === 0) return 0;
  const sorted = [...vals].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export class MultiSrtAdapter implements TelemetryFileAdapter {
  readonly id = "multi_srt";
  readonly displayName = "Sim Racing Telemetry CSV (ACC / AC / AMS2 / Generic SRT)";

  canHandle(probe: TelemetryFileProbe): boolean {
    if (!/\.(csv|tsv|txt)$/i.test(probe.filename)) return false;
    const firstLine = probe.headerText.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "";
    if (!firstLine.includes("\t")) return false;
    const cols = new Set(firstLine.split("\t").map((s) => s.trim()));
    if (isF1SrtHeader(cols)) return false;
    return (
      cols.has("validBin") &&
      cols.has("carId") &&
      cols.has("trackId") &&
      cols.has("lap_distance") &&
      cols.has("lap_time")
    );
  }

  async parseFile(
    input: TelemetryFileInput,
    onProgress?: (p: ParseProgress) => void
  ): Promise<ParseOutput> {
    const file = input.file;
    const totalBytes = file.size;
    const reader = file.stream().getReader();
    const decoder = new TextDecoder("utf-8");

    let buffer = "";
    let bytesRead = 0;
    let rowsProcessed = 0;
    let headerCols: string[] = [];
    let colIdx = new Map<string, number>();
    let headerSet = new Set<string>();
    let simInfo = detectSimFromFile(file.name, headerSet);
    let extraCandidateCols: Array<{ name: string; idx: number }> = [];
    const disc = createDynamicChannelDiscovery();

    // Session metadata
    let carIdRaw = "";
    let trackIdRaw = "";
    let trackLengthM = 0;
    let trackTempC = 0;
    let airTempC = 0;
    let rainStatusMax = 0;
    let gripStatusLast = -1;
    let gameModeCode = -1;
    let gameModeRawStr = "";
    let totalRows = 0;
    let validRows = 0;

    // Race-state & outcome trackers
    let firstObservedRawLap: number | null = null;
    let sawRaceStartFlag = false;
    let sawCheckeredFlag = false;
    let sawWhiteFlag = false;
    let sawBlackFlag = false;
    let sawGreenStartFlag = false;
    let prevFlag = -1;
    let prevPenaltyType = 0;
    let maxPenaltySec = 0;
    let hadRaceOnlyPenalty = false;
    let wasDisqualified = false;
    const dsqReasons = new Set<string>();
    const penaltyLabelsSeen = new Set<string>();
    let prevPitStatus = -1;
    let pitLaneVisits = 0;
    let tyreSetChanges = 0;
    let mandatoryPitSawZero = false;
    let mandatoryPitDone = false;
    let mandatoryPitFlippedToDone = false;
    let emittedMandatoryPitDone = false;
    let initialMissingPits = -1;
    let maxMissingPits = -1;
    let lastMissingPits = -1;
    let missingPitsDecremented = false;
    let pitWinStartRaw: number | null = null;
    let pitWinEndRaw: number | null = null;
    let startAiControl = false;
    let startPitLimiterOnTrack = false;
    let networkGame = -1;
    let penaltiesEnabled = -1;
    let firstPos = 0;
    let lastPos = 0;
    let maxPos = 0;
    const raceStartRows: RawSrtRow[] = [];

    // Setup / assists trackers
    let lastTcLvl = -1;
    let lastTcCutLvl = -1;
    let lastAbsLvl = -1;
    let lastEngineMap = -1;
    let lastBrakeBias = -1;
    let lastFrontPad = -1;
    let lastRearPad = -1;
    let lastTyreSet = -1;
    let autoShifterSum = 0;
    let autoShifterCount = 0;
    let aidStability = -1;
    let aidClutch = -1;
    let aidBlip = -1;
    let aidLine = -1;

    // Damage tracking (5 zones)
    const prevDmg = { front: 0, rear: 0, left: 0, right: 0, center: 0 };
    const events: TelemetryEvent[] = [];

    // Unit/polarity flags
    const rawPressSamples: number[] = [];
    const rawSuspSamples: number[] = [];
    const rawSlipAngleSamples: number[] = [];
    const rawClutchDriveSamples: number[] = [];
    const rawGxHeavyBrakeSamples: number[] = [];
    const rawGpsXSums = { min: Infinity, max: -Infinity };
    const rawGpsYSums = { min: Infinity, max: -Infinity };
    const rawGpsZSums = { min: Infinity, max: -Infinity };
    const dts: number[] = [];
    let maxGearObserved = 0;
    let maxSpeedObserved = 0;
    let hasAbsCol = false;
    let hasTcCol = false;
    let hasAbsActive = false;
    let hasTcActive = false;
    let hasClutchCol = false;
    let hasClutchActive = false;
    let hasHandbrakeCol = false;
    let hasHandbrakeActive = false;
    let hasTyreTempCol = false;
    let hasTyrePressCol = false;
    let hasTyreWearCol = false;
    let hasTyreWearVary = false;
    let hasBrakeTempCol = false;
    let hasSuspCol = false;
    let hasSlipCol = false;
    let hasSlipAngleCol = false;
    let hasTerrainCol = false;
    let hasTerrainVary = false;
    let hasFuelCol = false;
    let hasFuelPositive = false;
    let lastLapTimeGlobal = -1;
    let lastLapKey = -1;
    let maxThrRaw = 0;
    let maxBrkRaw = 0;
    let maxHbRaw = 0;
    let maxCltRaw = 0;
    let maxTyreWRaw = 0;

    const lapSegments: LapBucket[] = [];
    const raceStartSeg: LapBucket = { rawLap: 0, rows: raceStartRows, maxT: 0 };
    const pendingEvents: Array<{ seg: LapBucket; rowRef: RawSrtRow; event: TelemetryEvent }> = [];
    let sawPauseDiscontinuity = false;
    let currentSeg: LapBucket | null = null;

    const getIdx = (...names: string[]): number => {
      for (const n of names) {
        const i = colIdx.get(n);
        if (i !== undefined) return i;
      }
      return -1;
    };

    let idxValidBin = -1;
    let idxCarId = -1;
    let idxTrackId = -1;
    let idxTrackLen = -1;
    let idxLapNum = -1;
    let idxLapDist = -1;
    let idxLapTime = -1;
    let idxLastLapTime = -1;
    let idxLapInvalid = -1;
    let idxLapFlag = -1;
    let idxVx = -1, idxVy = -1, idxVz = -1;
    let idxSpeed = -1;
    let idxThr = -1, idxBrk = -1, idxClt = -1, idxStr = -1, idxHb = -1;
    let idxGear = -1, idxRpm = -1;
    let idxGx = -1, idxGy = -1, idxGz = -1;
    let idxWx = -1, idxWy = -1, idxWz = -1;
    let idxAbs = -1, idxTc = -1;
    let idxFuel = -1, idxKerb = -1;
    let idxTyreP: number[] = [-1, -1, -1, -1];
    let idxTyreT: number[] = [-1, -1, -1, -1];
    let idxTyreW: number[] = [-1, -1, -1, -1];
    let idxBrakeT: number[] = [-1, -1, -1, -1];
    let idxSusp: number[] = [-1, -1, -1, -1];
    let idxSlip: number[] = [-1, -1, -1, -1];
    let idxSlipA: number[] = [-1, -1, -1, -1];
    let idxTerrain: number[] = [-1, -1, -1, -1];
    let idxCompound = -1, idxTyreAge = -1, idxPos = -1;
    let idxTrackTemp = -1, idxAirTemp = -1, idxRain = -1, idxGrip = -1, idxGameMode = -1;
    let idxFlags = -1, idxPenalties = -1, idxPenaltyType = -1, idxPenaltiesEnabled = -1;
    let idxPitStatus = -1, idxPitLimiter = -1, idxMandatoryPit = -1, idxMissingPits = -1;
    let idxPitWinStart = -1, idxPitWinEnd = -1, idxAi = -1, idxNetworkGame = -1;
    let idxTcLvl = -1, idxTcCutLvl = -1, idxAbsLvl = -1, idxEngMap = -1;
    let idxBrakeBias = -1, idxFrontPad = -1, idxRearPad = -1, idxTyreSet = -1;
    let idxAutoShift = -1, idxAidStab = -1, idxAidClt = -1, idxAidBlip = -1, idxAidLine = -1;
    let idxDmgF = -1, idxDmgR = -1, idxDmgL = -1, idxDmgRi = -1, idxDmgC = -1;

    const initHeader = (line: string) => {
      headerCols = line.replace(/^\uFEFF/, "").split("\t").map((s) => s.trim());
      colIdx = new Map();
      headerSet = new Set(headerCols);
      headerCols.forEach((c, i) => {
        if (!colIdx.has(c)) colIdx.set(c, i);
      });
      simInfo = detectSimFromFile(file.name, headerSet);

      idxValidBin = getIdx("validBin");
      idxCarId = getIdx("carId");
      idxTrackId = getIdx("trackId");
      idxTrackLen = getIdx("trackLength");
      idxLapNum = getIdx("lapNum", "lap_number", "lapIndex");
      idxLapDist = getIdx("lap_distance");
      idxLapTime = getIdx("lap_time");
      idxLastLapTime = getIdx("last_lap_time", "lastLapTime");
      idxLapInvalid = getIdx("lap_time_invalid");
      idxLapFlag = getIdx("lapFlag");
      idxVx = getIdx("velocity_X");
      idxVy = getIdx("velocity_Y");
      idxVz = getIdx("velocity_Z");
      idxSpeed = getIdx("speed", "velocity");
      idxThr = getIdx("throttle");
      idxBrk = getIdx("brake");
      idxClt = getIdx("clutch");
      idxStr = getIdx("steering", "steer");
      idxHb = getIdx("handbrake");
      idxGear = getIdx("gear");
      idxRpm = getIdx("rpm");
      idxGx = getIdx("gforce_X");
      idxGy = getIdx("gforce_Y", "gforce_Z");
      idxGz = colIdx.has("gforce_Y") ? getIdx("gforce_Z") : -1;
      idxWx = getIdx("world_position_X");
      idxWy = getIdx("world_position_Y");
      idxWz = getIdx("world_position_Z");
      idxAbs = getIdx("abs");
      idxTc = getIdx("traction_ctrl");
      idxFuel = getIdx("fuel");
      idxKerb = getIdx("kerb_vibr");
      idxTyreP = [0, 1, 2, 3].map((w) => getIdx(`tyre_press_${w}`));
      idxTyreT = [0, 1, 2, 3].map((w) =>
        getIdx(`tyre_tempCore_${w}`, `tyre_temp_${w}`, `tyre_tempInner_${w}`, `tyre_tempSurface_${w}`)
      );
      idxTyreW = [0, 1, 2, 3].map((w) => getIdx(`tyre_wear_${w}`));
      idxBrakeT = [0, 1, 2, 3].map((w) => getIdx(`brake_temp_${w}`));
      idxSusp = [0, 1, 2, 3].map((w) => getIdx(`susp_pos_${w}`));
      idxSlip = [0, 1, 2, 3].map((w) => getIdx(`slipRatio_${w}`, `wheel_slip_${w}`, `wheelSlip_${w}`));
      idxSlipA = [0, 1, 2, 3].map((w) => getIdx(`slipAngle_${w}`));
      idxTerrain = [0, 1, 2, 3].map((w) => getIdx(`terrain_${w}`));
      idxCompound = getIdx("tyre_compound_0");
      idxTyreAge = getIdx("tyres_age");
      idxPos = getIdx("race_position");
      idxTrackTemp = getIdx("track_temp");
      idxAirTemp = getIdx("air_temp");
      idxRain = getIdx("rain_status", "weather");
      idxGrip = getIdx("track_grip_status");
      idxGameMode = getIdx("gameMode", "sessionType", "session_type", "session", "eventType");
      idxFlags = getIdx("flags_status");
      idxPenalties = getIdx("penalties");
      idxPenaltyType = getIdx("penalty_type");
      idxPenaltiesEnabled = getIdx("penaltiesEnabled");
      idxPitStatus = getIdx("pit_status");
      idxPitLimiter = getIdx("pit_limiter");
      idxMandatoryPit = getIdx("mandatory_pit");
      idxMissingPits = getIdx("missing_pits");
      idxPitWinStart = getIdx("pit_win_start", "pit_win_open", "pit_win_begin");
      if (idxPitWinStart < 0) {
        idxPitWinStart = headerCols.findIndex((c) => /^pit_win_(start|open|begin)/i.test(c));
      }
      idxPitWinEnd = getIdx("pit_win_end", "pit_win_close", "pit_win_finish");
      if (idxPitWinEnd < 0) {
        idxPitWinEnd = headerCols.findIndex((c) => /^pit_win_(end|close|finish)/i.test(c));
      }
      idxAi = getIdx("ai");
      idxNetworkGame = getIdx("networkGame");
      idxTcLvl = getIdx("tc_lvl");
      idxTcCutLvl = getIdx("tccut_lvl");
      idxAbsLvl = getIdx("abs_lvl");
      idxEngMap = getIdx("engine_map");
      idxBrakeBias = getIdx("front_brake_bias");
      idxFrontPad = getIdx("front_brake_type");
      idxRearPad = getIdx("rear_brake_type");
      idxTyreSet = getIdx("tyre_set");
      idxAutoShift = getIdx("auto_shifter");
      idxAidStab = getIdx("aid_stability");
      idxAidClt = getIdx("aid_clutch");
      idxAidBlip = getIdx("aid_blip");
      idxAidLine = getIdx("racingLineAssist");
      idxDmgF = getIdx("front_damage");
      idxDmgR = getIdx("rear_damage");
      idxDmgL = getIdx("left_damage");
      idxDmgRi = getIdx("right_damage");
      idxDmgC = getIdx("center_damage");

      hasAbsCol = idxAbs >= 0;
      hasTcCol = idxTc >= 0;
      hasClutchCol = idxClt >= 0;
      hasHandbrakeCol = idxHb >= 0;
      hasTyreTempCol = idxTyreT.some((i) => i >= 0);
      hasTyrePressCol = idxTyreP.some((i) => i >= 0);
      hasTyreWearCol = idxTyreW.some((i) => i >= 0);
      hasBrakeTempCol = idxBrakeT.some((i) => i >= 0);
      hasSuspCol = idxSusp.some((i) => i >= 0);
      hasSlipCol = idxSlip.some((i) => i >= 0);
      hasSlipAngleCol = idxSlipA.some((i) => i >= 0);
      hasTerrainCol = idxTerrain.some((i) => i >= 0);
      hasFuelCol = idxFuel >= 0;

      // Dynamic extra channel discovery candidates (capped to keep memory low)
      extraCandidateCols = [];
      for (let i = 0; i < headerCols.length; i++) {
        const name = headerCols[i];
        if (shouldConsiderExtraChannel(name) && extraCandidateCols.length < 24) {
          extraCandidateCols.push({ name, idx: i });
        }
      }
    };

    const numAt = (parts: string[], idx: number, fallback = 0): number => {
      if (idx < 0 || idx >= parts.length) return fallback;
      const v = Number(parts[idx]);
      return Number.isFinite(v) ? v : fallback;
    };

    const processLine = (line: string) => {
      if (!line) return;
      if (headerCols.length === 0) {
        initHeader(line);
        return;
      }
      totalRows++;
      const parts = line.split("\t");
      if (parts.length < 5) return;

      if (idxValidBin >= 0 && parts[idxValidBin] !== "1") return;

      // Filter garage/pause zero-car frames before updating metadata, events, or lap segments
      let spd = 0;
      if (idxVx >= 0 && idxVy >= 0) {
        const vx = numAt(parts, idxVx, 0);
        const vy = numAt(parts, idxVy, 0);
        const vz = idxVz >= 0 ? numAt(parts, idxVz, 0) : 0;
        spd = Math.hypot(vx, vy, vz) * MS_TO_KPH;
      } else if (idxSpeed >= 0) {
        spd = Math.abs(numAt(parts, idxSpeed, 0)) * MS_TO_KPH;
      }
      const thrRaw = numAt(parts, idxThr, 0);
      const brkRaw = numAt(parts, idxBrk, 0);
      const thrTmp = thrRaw <= 1.05 ? Math.max(0, Math.min(100, thrRaw * 100)) : Math.max(0, Math.min(100, thrRaw));
      const brkTmp = brkRaw <= 1.05 ? Math.max(0, Math.min(100, brkRaw * 100)) : Math.max(0, Math.min(100, brkRaw));
      const gear = Math.round(numAt(parts, idxGear, 0));
      const rpm = Math.round(numAt(parts, idxRpm, 0));
      const tyreT: [number, number, number, number] = [0, 0, 0, 0];
      for (let w = 0; w < 4; w++) {
        tyreT[w] = numAt(parts, idxTyreT[w], 0);
      }
      if (
        rpm <= 0 &&
        gear <= -1 &&
        spd < 1 &&
        thrTmp < 1 &&
        brkTmp < 1 &&
        (!hasTyreTempCol || tyreT.every((v) => v <= 0.5))
      ) {
        sawPauseDiscontinuity = true;
        lastLapTimeGlobal = -1;
        return;
      }

      if (thrRaw > maxThrRaw) maxThrRaw = thrRaw;
      if (brkRaw > maxBrkRaw) maxBrkRaw = brkRaw;
      const thr = thrTmp;
      const brk = brkTmp;

      validRows++;
      rowsProcessed++;
      const rowEvents: TelemetryEvent[] = [];

      if (!carIdRaw && idxCarId >= 0) carIdRaw = (parts[idxCarId] || "").trim();
      if (!trackIdRaw && idxTrackId >= 0) trackIdRaw = (parts[idxTrackId] || "").trim();
      if (trackLengthM <= 0 && idxTrackLen >= 0) {
        const tl = numAt(parts, idxTrackLen, 0);
        if (tl > 100) trackLengthM = Math.round(tl);
      }
      if (trackTempC <= 0 && idxTrackTemp >= 0) {
        const tt = numAt(parts, idxTrackTemp, 0);
        if (tt > 0) trackTempC = round1(tt);
      }
      if (airTempC <= 0 && idxAirTemp >= 0) {
        const at = numAt(parts, idxAirTemp, 0);
        if (at > 0) airTempC = round1(at);
      }
      if (idxRain >= 0) {
        const r = Math.round(numAt(parts, idxRain, 0));
        if (r > rainStatusMax) rainStatusMax = r;
      }
      if (idxGrip >= 0) {
        const g = Math.round(numAt(parts, idxGrip, -1));
        if (g >= 0) gripStatusLast = g;
      }
      if (gameModeCode < 0 && !gameModeRawStr && idxGameMode >= 0 && idxGameMode < parts.length) {
        const rawGm = (parts[idxGameMode] || "").trim();
        if (rawGm !== "") {
          const gmNum = Number(rawGm);
          if (Number.isFinite(gmNum)) {
            const gmInt = Math.round(gmNum);
            if (gmInt >= 0) gameModeCode = gmInt;
          } else {
            gameModeRawStr = rawGm;
          }
        }
      }

      const rawLap = idxLapNum >= 0 ? Math.round(numAt(parts, idxLapNum, 0)) : 0;
      const lapFlag = idxLapFlag >= 0 ? Math.round(numAt(parts, idxLapFlag, 0)) : 0;
      const dist = numAt(parts, idxLapDist, 0);
      const time = numAt(parts, idxLapTime, 0);
      const lastLapTime = idxLastLapTime >= 0 ? numAt(parts, idxLastLapTime, 0) : 0;
      if (firstObservedRawLap === null) firstObservedRawLap = rawLap;

      const flags = idxFlags >= 0 ? Math.round(numAt(parts, idxFlags, 0)) : 0;
      const penaltyType = idxPenaltyType >= 0 ? Math.round(numAt(parts, idxPenaltyType, 0)) : 0;
      const penaltySec = idxPenalties >= 0 ? numAt(parts, idxPenalties, 0) : 0;
      const pitStatus = idxPitStatus >= 0 ? Math.round(numAt(parts, idxPitStatus, 0)) : 0;
      const pitLimiter = idxPitLimiter >= 0 ? Math.round(numAt(parts, idxPitLimiter, 0)) : 0;
      const mandatoryPit = idxMandatoryPit >= 0 ? Math.round(numAt(parts, idxMandatoryPit, -1)) : -1;
      const missingPitsRaw = idxMissingPits >= 0 ? Math.round(numAt(parts, idxMissingPits, -1)) : -1;
      const aiCtrl = idxAi >= 0 ? Math.round(numAt(parts, idxAi, 0)) : 0;
      const netGame = idxNetworkGame >= 0 ? Math.round(numAt(parts, idxNetworkGame, -1)) : -1;
      const penEnabled = idxPenaltiesEnabled >= 0 ? Math.round(numAt(parts, idxPenaltiesEnabled, -1)) : -1;

      if (networkGame < 0 && netGame >= 0) networkGame = netGame;
      if (penaltiesEnabled < 0 && penEnabled >= 0) penaltiesEnabled = penEnabled;

      if (idxPitWinStart >= 0 && pitWinStartRaw === null && idxPitWinStart < parts.length) {
        const sVal = Number(parts[idxPitWinStart]);
        if (parts[idxPitWinStart] !== "" && Number.isFinite(sVal)) pitWinStartRaw = sVal;
      }
      if (idxPitWinEnd >= 0 && pitWinEndRaw === null && idxPitWinEnd < parts.length) {
        const eVal = Number(parts[idxPitWinEnd]);
        if (parts[idxPitWinEnd] !== "" && Number.isFinite(eVal)) pitWinEndRaw = eVal;
      }

      if (missingPitsRaw >= 0 && missingPitsRaw < 200) {
        if (initialMissingPits < 0) initialMissingPits = missingPitsRaw;
        if (missingPitsRaw > maxMissingPits) maxMissingPits = missingPitsRaw;
        if (initialMissingPits >= 1 && missingPitsRaw < initialMissingPits) {
          missingPitsDecremented = true;
        }
        lastMissingPits = missingPitsRaw;
        if (initialMissingPits >= 1 && missingPitsRaw === 0 && !emittedMandatoryPitDone) {
          emittedMandatoryPitDone = true;
          rowEvents.push({
            lap: rawLap + 1,
            distance_m: Math.round(dist),
            lap_time_s: round2(time),
            category: "PIT",
            message: "Mandatory pit stop completed",
          });
        }
      }

      if (mandatoryPit === 0) mandatoryPitSawZero = true;
      if (mandatoryPit === 1) {
        mandatoryPitDone = true;
        if (mandatoryPitSawZero && !mandatoryPitFlippedToDone) {
          mandatoryPitFlippedToDone = true;
          if (!emittedMandatoryPitDone) {
            emittedMandatoryPitDone = true;
            rowEvents.push({
              lap: rawLap + 1,
              distance_m: Math.round(dist),
              lap_time_s: round2(time),
              category: "PIT",
              message: "Mandatory pit stop completed",
            });
          }
        }
      }

      if (idxFlags >= 0) {
        if (prevFlag === -1) {
          if (flags === 5) {
            sawCheckeredFlag = true;
            rowEvents.push({ lap: rawLap + 1, distance_m: Math.round(dist), lap_time_s: round2(time), category: "FLAG", message: ACC_FLAG_LABELS[5] });
          } else if (flags === 4) {
            sawWhiteFlag = true;
            rowEvents.push({ lap: rawLap + 1, distance_m: Math.round(dist), lap_time_s: round2(time), category: "FLAG", message: ACC_FLAG_LABELS[4] });
          } else if (flags === 3) {
            sawBlackFlag = true;
            rowEvents.push({ lap: rawLap + 1, distance_m: Math.round(dist), lap_time_s: round2(time), category: "FLAG", message: ACC_FLAG_LABELS[3] });
          } else if (flags === 7 && (rawLap === firstObservedRawLap || lapFlag === 1) && dist <= 500) {
            sawGreenStartFlag = true;
            rowEvents.push({ lap: rawLap + 1, distance_m: Math.round(dist), lap_time_s: round2(time), category: "FLAG", message: ACC_FLAG_LABELS[7] });
          }
        } else if (flags !== prevFlag) {
          if (flags === 5) sawCheckeredFlag = true;
          if (flags === 4) sawWhiteFlag = true;
          if (flags === 3) sawBlackFlag = true;
          if (flags === 7 && (rawLap === firstObservedRawLap || lapFlag === 1) && dist <= 500 && prevFlag !== 2) {
            sawGreenStartFlag = true;
          }
          if (flags > 0 && ACC_FLAG_LABELS[flags]) {
            rowEvents.push({
              lap: rawLap + 1,
              distance_m: Math.round(dist),
              lap_time_s: round2(time),
              category: "FLAG",
              message: ACC_FLAG_LABELS[flags],
            });
          }
        }
        prevFlag = flags;
      }

      if (idxPenaltyType >= 0 && penaltyType > 0 && penaltyType !== prevPenaltyType) {
        const label = ACC_PENALTY_LABELS[penaltyType] ?? `Penalty #${penaltyType}`;
        penaltyLabelsSeen.add(label);
        rowEvents.push({
          lap: rawLap + 1,
          distance_m: Math.round(dist),
          lap_time_s: round2(time),
          category: "PENALTY",
          message: label,
        });
        if (ACC_RACE_ONLY_PENALTIES.has(penaltyType)) hadRaceOnlyPenalty = true;
        if (ACC_DSQ_PENALTIES.has(penaltyType)) {
          wasDisqualified = true;
          dsqReasons.add(label);
        }
      }
      prevPenaltyType = penaltyType;

      if (idxPenalties >= 0 && penaltySec > maxPenaltySec + 0.5) {
        maxPenaltySec = penaltySec;
        rowEvents.push({
          lap: rawLap + 1,
          distance_m: Math.round(dist),
          lap_time_s: round2(time),
          category: "PENALTY",
          message: `Time penalty updated: ${round1(penaltySec)}s`,
        });
      }

      if (idxPitStatus >= 0) {
        if (prevPitStatus === 0 && pitStatus > 0) {
          pitLaneVisits++;
          rowEvents.push({
            lap: rawLap + 1,
            distance_m: Math.round(dist),
            lap_time_s: round2(time),
            category: "PIT",
            message: "Entered pit lane",
          });
        } else if (prevPitStatus > 0 && pitStatus === 0) {
          rowEvents.push({
            lap: rawLap + 1,
            distance_m: Math.round(dist),
            lap_time_s: round2(time),
            category: "PIT",
            message: "Exited pit lane",
          });
        }
        prevPitStatus = pitStatus;
      }

      if (lapFlag === 1 || (rawLap === firstObservedRawLap && dist <= 250)) {
        if (aiCtrl === 1 && pitStatus === 0) startAiControl = true;
        if (pitLimiter === 1 && pitStatus === 0) startPitLimiterOnTrack = true;
      }

      const posVal = idxPos >= 0 ? Math.round(numAt(parts, idxPos, 0)) : 0;
      if (posVal > 0) {
        if (firstPos === 0) firstPos = posVal;
        lastPos = posVal;
        if (posVal > maxPos) maxPos = posVal;
      }

      if (rawLap === lastLapKey && lastLapTimeGlobal >= 0) {
        const dt = time - lastLapTimeGlobal;
        if (dt > 0.002 && dt < 0.2 && dts.length < 4000) dts.push(dt);
      }
      lastLapKey = rawLap;
      lastLapTimeGlobal = time;

      if (spd > maxSpeedObserved) maxSpeedObserved = spd;

      const cltRaw = idxClt >= 0 ? numAt(parts, idxClt, 0) : 0;
      const str = Math.max(-1, Math.min(1, numAt(parts, idxStr, 0)));
      const hbRaw = idxHb >= 0 ? numAt(parts, idxHb, 0) : 0;
      if (cltRaw > maxCltRaw) maxCltRaw = cltRaw;
      if (hbRaw > maxHbRaw) maxHbRaw = hbRaw;
      if (hbRaw > 5) hasHandbrakeActive = true;

      if (gear > maxGearObserved && gear < 12) maxGearObserved = gear;

      const gxRaw = numAt(parts, idxGx, 0);
      const gy = numAt(parts, idxGy, 0);
      const gz = idxGz >= 0 ? numAt(parts, idxGz, 0) : 0;

      const wx = numAt(parts, idxWx, 0);
      const wy = numAt(parts, idxWy, 0);
      const wz = numAt(parts, idxWz, 0);
      if (wx !== 0 || wy !== 0) {
        if (wx < rawGpsXSums.min) rawGpsXSums.min = wx;
        if (wx > rawGpsXSums.max) rawGpsXSums.max = wx;
        if (wy < rawGpsYSums.min) rawGpsYSums.min = wy;
        if (wy > rawGpsYSums.max) rawGpsYSums.max = wy;
      }
      if (wz !== 0) {
        if (wz < rawGpsZSums.min) rawGpsZSums.min = wz;
        if (wz > rawGpsZSums.max) rawGpsZSums.max = wz;
      }

      const absVal = idxAbs >= 0 ? numAt(parts, idxAbs, 0) : 0;
      const tcVal = idxTc >= 0 ? numAt(parts, idxTc, 0) : 0;
      if (absVal > 0.01) hasAbsActive = true;
      if (tcVal > 0.01) hasTcActive = true;

      const fuel = idxFuel >= 0 ? numAt(parts, idxFuel, 0) : 0;
      if (fuel > 0.05) hasFuelPositive = true;

      if (spd > 40 && gear > 0 && thr > 20 && rawClutchDriveSamples.length < 1500) {
        rawClutchDriveSamples.push(cltRaw);
      }
      if (cltRaw > 0.05 && cltRaw < 0.95) hasClutchActive = true;
      if (brk > 70 && thr < 10 && rawGxHeavyBrakeSamples.length < 1500) {
        rawGxHeavyBrakeSamples.push(gxRaw);
      }

      const tyreP: [number, number, number, number] = [0, 0, 0, 0];
      const tyreW: [number, number, number, number] = [0, 0, 0, 0];
      const brakeT: [number, number, number, number] = [0, 0, 0, 0];
      const susp: [number, number, number, number] = [0, 0, 0, 0];
      const slip: [number, number, number, number] = [0, 0, 0, 0];
      const slipAngle: [number, number, number, number] = [0, 0, 0, 0];
      const terrain: [number, number, number, number] = [0, 0, 0, 0];

      for (let w = 0; w < 4; w++) {
        tyreP[w] = numAt(parts, idxTyreP[w], 0);
        tyreW[w] = numAt(parts, idxTyreW[w], 0);
        if (tyreW[w] > maxTyreWRaw) maxTyreWRaw = tyreW[w];
        brakeT[w] = numAt(parts, idxBrakeT[w], 0);
        susp[w] = numAt(parts, idxSusp[w], 0);
        slip[w] = numAt(parts, idxSlip[w], 0);
        slipAngle[w] = numAt(parts, idxSlipA[w], 0);
        terrain[w] = Math.round(numAt(parts, idxTerrain[w], 0));
      }
      if (tyreP[0] > 0 && rawPressSamples.length < 500) rawPressSamples.push(tyreP[0]);
      if (susp[0] > 0 && rawSuspSamples.length < 500) rawSuspSamples.push(susp[0]);
      if (Math.abs(slipAngle[0]) > 0.001 && rawSlipAngleSamples.length < 500) {
        rawSlipAngleSamples.push(Math.abs(slipAngle[0]));
      }
      if (tyreW[0] > 0 && tyreW[0] !== 100 && tyreW[0] !== 1) hasTyreWearVary = true;
      if (terrain.some((t) => t > 0)) hasTerrainVary = true;

      // Electronics / setup tracking + change events
      const tcLvl = idxTcLvl >= 0 ? Math.round(numAt(parts, idxTcLvl, -1)) : -1;
      const tcCutLvl = idxTcCutLvl >= 0 ? Math.round(numAt(parts, idxTcCutLvl, -1)) : -1;
      const absLvl = idxAbsLvl >= 0 ? Math.round(numAt(parts, idxAbsLvl, -1)) : -1;
      const engMap = idxEngMap >= 0 ? Math.round(numAt(parts, idxEngMap, -1)) : -1;
      const bBias = idxBrakeBias >= 0 ? numAt(parts, idxBrakeBias, -1) : -1;
      const fPad = idxFrontPad >= 0 ? Math.round(numAt(parts, idxFrontPad, -1)) : -1;
      const rPad = idxRearPad >= 0 ? Math.round(numAt(parts, idxRearPad, -1)) : -1;
      const tSet = idxTyreSet >= 0 ? Math.round(numAt(parts, idxTyreSet, -1)) : -1;

      if (tcLvl >= 0 && lastTcLvl >= 0 && tcLvl !== lastTcLvl) {
        rowEvents.push({ lap: rawLap + 1, distance_m: Math.round(dist), lap_time_s: round2(time), category: "SETUP", message: `TC level changed: ${lastTcLvl} -> ${tcLvl}` });
      }
      if (absLvl >= 0 && lastAbsLvl >= 0 && absLvl !== lastAbsLvl) {
        rowEvents.push({ lap: rawLap + 1, distance_m: Math.round(dist), lap_time_s: round2(time), category: "SETUP", message: `ABS level changed: ${lastAbsLvl} -> ${absLvl}` });
      }
      if (bBias >= 0 && lastBrakeBias >= 0 && Math.abs(bBias - lastBrakeBias) >= 0.005) {
        const oldPct = round1(lastBrakeBias <= 1 ? lastBrakeBias * 100 : lastBrakeBias);
        const newPct = round1(bBias <= 1 ? bBias * 100 : bBias);
        rowEvents.push({ lap: rawLap + 1, distance_m: Math.round(dist), lap_time_s: round2(time), category: "SETUP", message: `Brake bias changed: ${oldPct}% -> ${newPct}%` });
      }
      if (engMap >= 0 && lastEngineMap >= 0 && engMap !== lastEngineMap) {
        rowEvents.push({ lap: rawLap + 1, distance_m: Math.round(dist), lap_time_s: round2(time), category: "SETUP", message: `Engine map changed: ${lastEngineMap} -> ${engMap}` });
      }

      if (tcLvl >= 0) lastTcLvl = tcLvl;
      if (tcCutLvl >= 0) lastTcCutLvl = tcCutLvl;
      if (absLvl >= 0) lastAbsLvl = absLvl;
      if (engMap >= 0) lastEngineMap = engMap;
      if (bBias >= 0) lastBrakeBias = bBias;
      if (fPad >= 0) lastFrontPad = fPad;
      if (rPad >= 0) lastRearPad = rPad;
      if (tSet >= 0 && lastTyreSet >= 0 && tSet !== lastTyreSet) {
        tyreSetChanges++;
        rowEvents.push({
          lap: rawLap + 1,
          distance_m: Math.round(dist),
          lap_time_s: round2(time),
          category: "PIT",
          message: `Tyre set changed: Set ${lastTyreSet} -> Set ${tSet}`,
        });
      }
      if (tSet >= 0) lastTyreSet = tSet;

      if (idxAutoShift >= 0) {
        autoShifterSum += numAt(parts, idxAutoShift, 0);
        autoShifterCount++;
      }
      if (idxAidStab >= 0) aidStability = numAt(parts, idxAidStab, -1);
      if (idxAidClt >= 0) aidClutch = numAt(parts, idxAidClt, -1);
      if (idxAidBlip >= 0) aidBlip = numAt(parts, idxAidBlip, -1);
      if (idxAidLine >= 0) aidLine = numAt(parts, idxAidLine, -1);

      // 5-zone damage detection
      const checkDmg = (zone: keyof typeof prevDmg, idx: number, label: string) => {
        if (idx < 0) return;
        const val = numAt(parts, idx, 0);
        if (val > prevDmg[zone] + 0.5) {
          rowEvents.push({
            lap: rawLap + 1,
            distance_m: Math.round(dist),
            lap_time_s: round2(time),
            category: "DAMAGE",
            message: `${label} damage increased (${round1(prevDmg[zone])} -> ${round1(val)} damage pts)`,
          });
        }
        prevDmg[zone] = val;
      };
      checkDmg("front", idxDmgF, "Front");
      checkDmg("rear", idxDmgR, "Rear");
      checkDmg("left", idxDmgL, "Left");
      checkDmg("right", idxDmgRi, "Right");
      checkDmg("center", idxDmgC, "Center");

      const extra: Record<string, number> = {};
      for (let e = 0; e < extraCandidateCols.length; e++) {
        const cand = extraCandidateCols[e];
        const rawStr = parts[cand.idx];
        if (rawStr === undefined || rawStr === "") continue;
        const v = Number(rawStr);
        if (!Number.isFinite(v)) continue;
        recordExtraChannelSample(disc, cand.name, v, rawStr, false);
        extra[cand.name] = v;
      }

      const avgSlipA =
        (Math.abs(slipAngle[0]) + Math.abs(slipAngle[1]) + Math.abs(slipAngle[2]) + Math.abs(slipAngle[3])) / 4;

      const rowObj: RawSrtRow = {
        d: dist,
        t: time,
        lastLapTime,
        spd,
        thr: thrRaw,
        brk: brkRaw,
        cltRaw,
        str,
        hb: hbRaw,
        g: gear,
        rpm,
        gxRaw,
        gy,
        gz,
        x: wx,
        y: wy,
        z: wz,
        yaw: avgSlipA,
        abs: absVal,
        tc: tcVal,
        fuel,
        kerbVibr: idxKerb >= 0 ? numAt(parts, idxKerb, 0) : 0,
        tyreP,
        tyreT,
        tyreW,
        brakeT,
        susp,
        slip,
        slipAngle,
        terrain,
        compoundCode: idxCompound >= 0 ? Math.round(numAt(parts, idxCompound, -1)) : -1,
        tyreAge: idxTyreAge >= 0 ? Math.round(numAt(parts, idxTyreAge, 0)) : 0,
        pos: posVal,
        pitStatus,
        lapFlag,
        invalid: idxLapInvalid >= 0 ? numAt(parts, idxLapInvalid, 0) > 0 : false,
        extra,
      };

      if (lapFlag === 1) {
        sawRaceStartFlag = true;
        raceStartSeg.rows.push(rowObj);
        if (time > raceStartSeg.maxT) raceStartSeg.maxT = time;
        for (const ev of rowEvents) {
          pendingEvents.push({ seg: raceStartSeg, rowRef: rowObj, event: ev });
        }
        return;
      }

      if (!currentSeg) {
        currentSeg = { rawLap, rows: [rowObj], maxT: time };
        lapSegments.push(currentSeg);
      } else {
        const prevRow = currentSeg.rows[currentSeg.rows.length - 1];
        if (rawLap === currentSeg.rawLap) {
          const splitAfterPause =
            sawPauseDiscontinuity && currentSeg.rows.length >= 10 && time < currentSeg.maxT - 3;
          const splitOnTimerReset =
            currentSeg.maxT > 10 && time < 3 && prevRow.t - time > 5;
          if (splitAfterPause || splitOnTimerReset) {
            currentSeg = { rawLap, rows: [rowObj], maxT: time };
            lapSegments.push(currentSeg);
          } else {
            currentSeg.rows.push(rowObj);
            if (time > currentSeg.maxT) currentSeg.maxT = time;
          }
        } else if (
          rawLap === currentSeg.rawLap + 1 &&
          currentSeg.maxT > 10 &&
          time >= prevRow.t - 0.5 &&
          time > 10
        ) {
          // Reverse S/F desync: lap counter flipped while lap_time is still stale from previous lap
          currentSeg.rows.push(rowObj);
          if (time > currentSeg.maxT) currentSeg.maxT = time;
        } else if (
          rawLap === currentSeg.rawLap + 1 &&
          currentSeg.rows.length <= 8 &&
          currentSeg.maxT < 3 &&
          time >= prevRow.t &&
          time < 5
        ) {
          // Early timer-reset prefix merge: first 1-8 frames reset before the lap counter flipped
          currentSeg.rawLap = rawLap;
          currentSeg.rows.push(rowObj);
          if (time > currentSeg.maxT) currentSeg.maxT = time;
        } else {
          currentSeg = { rawLap, rows: [rowObj], maxT: time };
          lapSegments.push(currentSeg);
        }
      }
      sawPauseDiscontinuity = false;
      const targetSeg = currentSeg;
      for (const ev of rowEvents) {
        pendingEvents.push({ seg: targetSeg, rowRef: rowObj, event: ev });
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        bytesRead += value.byteLength;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, nl).replace(/\r$/, "");
          buffer = buffer.slice(nl + 1);
          processLine(line);
        }
        onProgress?.({ bytesRead, totalBytes, rowsProcessed, stage: "reading" });
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) processLine(buffer.replace(/\r$/, ""));

    let raceStartSeparateTimeS = 0;
    if (raceStartRows.length >= 10 && !lapSegments.some((s) => s.rawLap === 0)) {
      raceStartSeg.maxT = raceStartRows.reduce((m, r) => (r.t > m ? r.t : m), 0);
      lapSegments.unshift(raceStartSeg);
    } else if (raceStartRows.length > 0) {
      const firstT = raceStartRows[0].t;
      const lastT = raceStartRows[raceStartRows.length - 1].t;
      raceStartSeparateTimeS = Math.max(0, lastT - firstT);
    }

    if (validRows === 0 || lapSegments.length === 0) {
      throw new Error(`No valid telemetry rows found in ${file.name}.`);
    }

    onProgress?.({ bytesRead: totalBytes, totalBytes, rowsProcessed, stage: "analyzing" });

    // Auto-calibrate units & polarities
    const isAcc = simInfo.sim === "acc";
    const medianDt = computeMedianDt(dts);
    const sampleRateHz = Math.max(10, Math.min(240, round1(1 / medianDt)));

    const pressMedian = medianOf(rawPressSamples);
    const pressScale = pressMedian > 5000 ? PA_TO_PSI : pressMedian > 0.5 && pressMedian < 6 ? BAR_TO_PSI : 1;

    const suspMedian = medianOf(rawSuspSamples);
    const suspScale = suspMedian > 0 && suspMedian < 1.0 ? 1000 : 1;

    const slipAngleMedian = medianOf(rawSlipAngleSamples);
    const slipAngleScale = slipAngleMedian > 0 && slipAngleMedian < 3.5 ? RAD_TO_DEG : 1;

    const invertClutch =
      rawClutchDriveSamples.length >= 20
        ? medianOf(rawClutchDriveSamples) > 0.5
        : isAcc;
    const invertGx =
      rawGxHeavyBrakeSamples.length >= 5
        ? medianOf(rawGxHeavyBrakeSamples) > 0.25
        : isAcc;

    const hasGps = rawGpsXSums.max > rawGpsXSums.min + 10 && rawGpsYSums.max > rawGpsYSums.min + 10;
    const hasElev = rawGpsZSums.max > rawGpsZSums.min + 1.0;

    // Normalize car/track
    const trackCity = normalizeTrackName(trackIdRaw || "Unknown Track", simInfo.sim);
    let carDisplay = carIdRaw || "Unknown Car";
    let carClass = "";
    if (isAcc) {
      const dec = decodeAccCar(carIdRaw);
      carDisplay = dec.name;
      carClass = dec.carClass;
    } else if (carIdRaw) {
      carDisplay = carIdRaw.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    }

    const { dynamic: extraChannels, constants: autoConstants } = selectExtraChannels(disc, 8);

    // Drop tiny orphan segments (< 10 rows) and trim stray S/F desync boundary frames
    let sortedRawLaps = lapSegments.filter((seg) => seg.rows.length >= 10);
    for (const seg of sortedRawLaps) {
      let trimmed = 0;
      while (
        seg.rows.length > 15 &&
        trimmed < 5 &&
        seg.maxT > 10 &&
        seg.rows[seg.rows.length - 1].t < seg.maxT - 5
      ) {
        seg.rows.pop();
        trimmed++;
      }
      const checkLim = Math.min(6, seg.rows.length - 1);
      let leadDrop = 0;
      for (let k = 0; k < checkLim; k++) {
        if (seg.rows[k].t > 15 && seg.rows[k + 1].t < 5) {
          leadDrop = k + 1;
          break;
        }
      }
      if (leadDrop > 0 && leadDrop <= 5) {
        seg.rows.splice(0, leadDrop);
      }
      seg.maxT = seg.rows.reduce((m, r) => (r.t > m ? r.t : m), 0);
    }

    // Reconstruct distance from speed integration on segments with missing lap_distance
    let rawMaxD = 0;
    const reconstructedSegs = new Set<LapBucket>();
    for (const seg of sortedRawLaps) {
      let segRawMaxD = 0;
      let segMaxSpd = 0;
      for (const r of seg.rows) {
        if (r.d > segRawMaxD) segRawMaxD = r.d;
        if (r.spd > segMaxSpd) segMaxSpd = r.spd;
      }
      if (segRawMaxD > rawMaxD) rawMaxD = segRawMaxD;
      if (segRawMaxD < 50 && segMaxSpd > 20 && seg.rows.length >= 10) {
        reconstructedSegs.add(seg);
        let cumD = 0;
        seg.rows[0].d = 0;
        for (let i = 1; i < seg.rows.length; i++) {
          let dt = seg.rows[i].t - seg.rows[i - 1].t;
          if (!Number.isFinite(dt) || dt < 0) dt = 0;
          if (dt === 0 && seg.rows[i].spd > 1) dt = medianDt;
          if (dt > 0.25) dt = 0.25;
          cumD += (seg.rows[i].spd / MS_TO_KPH) * dt;
          seg.rows[i].d = cumD;
        }
      }
    }

    // Resolve track length if missing: raw non-reconstructed maxD -> known table -> reconstructed maxD
    if (trackLengthM <= 0) {
      if (rawMaxD > 100) {
        trackLengthM = Math.round(rawMaxD);
      } else {
        const knownLen = getKnownTrackLengthM(trackCity);
        if (knownLen > 0) {
          trackLengthM = knownLen;
        } else {
          let maxReconD = 0;
          for (const seg of sortedRawLaps) {
            for (const r of seg.rows) {
              if (r.d > maxReconD) maxReconD = r.d;
            }
          }
          if (maxReconD > 100) trackLengthM = Math.round(maxReconD);
        }
      }
    }
    if (trackLengthM > 100) {
      const cap = trackLengthM * 1.05;
      for (const seg of reconstructedSegs) {
        for (const r of seg.rows) {
          if (r.d > cap) r.d = cap;
          else if (r.d < 0) r.d = 0;
        }
      }
      // Trim stale leading S/F distance-wrap frames (normalizedCarPosition still >85% while lap_time already reset)
      for (const seg of sortedRawLaps) {
        const checkLim = Math.min(6, seg.rows.length - 1);
        let distLeadDrop = 0;
        for (let k = 0; k < checkLim; k++) {
          if (
            seg.rows[k].pitStatus === 0 &&
            seg.rows[k].t < 5 &&
            seg.rows[k].d > trackLengthM * 0.85 &&
            seg.rows[k + 1].d < trackLengthM * 0.15
          ) {
            distLeadDrop = k + 1;
            break;
          }
        }
        if (distLeadDrop > 0 && distLeadDrop <= 5 && seg.rows.length - distLeadDrop >= 10) {
          seg.rows.splice(0, distLeadDrop);
          seg.maxT = seg.rows.reduce((m, r) => (r.t > m ? r.t : m), 0);
        }
      }
    }

    // Harvest official last_lap_time hints from the following segment before omitting short ACC stub laps
    const lastLapHintBySeg = new Map<LapBucket, number>();
    for (let i = 0; i + 1 < sortedRawLaps.length; i++) {
      const seg = sortedRawLaps[i];
      if (seg.maxT <= 10) continue;
      const nextRows = sortedRawLaps[i + 1].rows;
      for (let k = 0; k < Math.min(20, nextRows.length); k++) {
        const llt = nextRows[k].lastLapTime;
        if (llt > 0 && llt < 3600 && Math.abs(llt - seg.maxT) <= 3.0) {
          lastLapHintBySeg.set(seg, round3(llt));
          break;
        }
      }
    }

    // Compute true contiguous track coverage per segment and omit <12% ACC post-race/stub laps
    const segCoverageBySeg = new Map<LapBucket, number>();
    for (const seg of sortedRawLaps) {
      const cov =
        trackLengthM > 0
          ? computeLapCoveragePct(seg.rows.map((r) => r.d), trackLengthM)
          : 100;
      segCoverageBySeg.set(seg, cov);
    }
    let omittedLeadingShortLap = false;
    if (isAcc && trackLengthM > 100 && sortedRawLaps.length > 1) {
      const substantialLaps = sortedRawLaps.filter(
        (seg) =>
          reconstructedSegs.has(seg) ||
          (segCoverageBySeg.get(seg) ?? 100) >= ACC_MIN_LAP_COVERAGE_PCT
      );
      if (substantialLaps.length > 0) {
        omittedLeadingShortLap = substantialLaps[0] !== sortedRawLaps[0];
        sortedRawLaps = substantialLaps;
      }
    }

    // Assign lap numbers sequentially (1, 2, 3, ...) unless raw lap numbers are strictly
    // contiguous (+1 per segment) with no dropped leading short-lap stubs — recovers
    // previously recorded ACC CSVs with +2 S/F lapShift gaps (1,3,5,7 or 1,2,4,6,8),
    // pause splits, and omitted mid-session <12% stubs while keeping mid-race starts (5,6,7).
    let strictlyContiguous = sortedRawLaps.length > 0 && !omittedLeadingShortLap;
    for (let i = 1; i < sortedRawLaps.length; i++) {
      if (sortedRawLaps[i].rawLap !== sortedRawLaps[i - 1].rawLap + 1) {
        strictlyContiguous = false;
        break;
      }
    }
    const lapOffset = sortedRawLaps.length > 0 && sortedRawLaps[0].rawLap === 0 ? 1 : 0;
    const lapNumbers = sortedRawLaps.map((seg, i) =>
      strictlyContiguous ? seg.rawLap + lapOffset : i + 1
    );
    const segToLapNumber = new Map<LapBucket, number>();
    sortedRawLaps.forEach((seg, i) => segToLapNumber.set(seg, lapNumbers[i]));
    const lastActiveLapNum = lapNumbers.length > 0 ? lapNumbers[lapNumbers.length - 1] : 1;
    for (const pe of pendingEvents) {
      const mappedLap = segToLapNumber.get(pe.seg);
      if (mappedLap !== undefined) {
        pe.event.lap = mappedLap;
        if (pe.event.distance_m === 0 && pe.rowRef.d > 0) {
          pe.event.distance_m = Math.round(pe.rowRef.d);
        }
        events.push(pe.event);
      } else if (pe.seg === raceStartSeg && raceStartRows.length >= 10) {
        events.push(pe.event);
      } else if (
        pe.event.category === "FLAG" &&
        pe.event.message === ACC_FLAG_LABELS[5] &&
        sortedRawLaps.length > 0
      ) {
        pe.event.lap = lastActiveLapNum;
        pe.event.distance_m = Math.round(trackLengthM);
        events.push(pe.event);
      }
    }

    // Estimate p95 lateral G for discipline inference
    const sampleLatG: number[] = [];
    for (const b of sortedRawLaps) {
      for (let i = 0; i < b.rows.length; i += Math.max(1, Math.floor(b.rows.length / 200))) {
        sampleLatG.push(Math.abs(b.rows[i].gy));
      }
    }
    sampleLatG.sort((a, b) => a - b);
    const p95LatG = sampleLatG.length > 0 ? sampleLatG[Math.floor(sampleLatG.length * 0.95)] : 0;

    const thrScale = maxThrRaw > 1.05 ? 1 : 100;
    const brkScale = maxBrkRaw > 1.05 ? 1 : 100;
    const hbScale = maxHbRaw > 1.05 ? 1 : 100;
    const cltIs0To100 = maxCltRaw > 1.05;
    const tyreWearScale = maxTyreWRaw > 1.05 ? 1 : 100;
    hasHandbrakeActive = hasHandbrakeCol && maxHbRaw * hbScale > 5;

    const caps: SessionCapabilities = {
      has_ers: false,
      has_aero_drs: false,
      has_overtake: false,
      has_abs_tc_channels: hasAbsCol || hasTcCol || hasAbsActive || hasTcActive,
      has_clutch: hasClutchCol && hasClutchActive,
      has_handbrake: hasHandbrakeCol && hasHandbrakeActive,
      has_tyre_temps: hasTyreTempCol,
      has_tyre_pressures: hasTyrePressCol && rawPressSamples.length > 0,
      has_tyre_wear: hasTyreWearCol && hasTyreWearVary,
      has_brake_temps: hasBrakeTempCol,
      has_suspension: hasSuspCol && rawSuspSamples.length > 0,
      has_slip: hasSlipCol,
      has_terrain: hasTerrainCol && hasTerrainVary,
      has_fuel: hasFuelCol && hasFuelPositive,
      fuel_unit: "L",
      has_gps: hasGps || sortedRawLaps.some((b) => b.rows.length > 30),
      gps_reconstructed: !hasGps,
      has_elevation: hasElev,
      has_yaw: hasSlipAngleCol && rawSlipAngleSamples.length > 0,
      max_gear: Math.max(5, maxGearObserved || 6),
      ...(extraChannels.length > 0 ? { extra_channels: extraChannels } : {}),
    };

    const discipline: RacingDiscipline = inferDisciplineFromTelemetry({
      carId: carIdRaw,
      sim: simInfo.sim,
      caps,
      maxSpeedKph: maxSpeedObserved,
      p95LatG,
      sessionFormat: "circuit",
    });

    const surfaceType: SurfaceType = rainStatusMax >= 2 ? "wet_tarmac" : "tarmac";
    const weatherStr =
      (RAIN_LABELS[rainStatusMax] ?? (rainStatusMax > 0 ? "Wet" : "Dry")) +
      (gripStatusLast >= 0 && GRIP_LABELS[gripStatusLast] ? ` (${GRIP_LABELS[gripStatusLast]} Track)` : "");

    const laps: LapSummary[] = [];
    const traces: LapTraceBundle[] = [];
    const fullLaps60Hz: FullLapTrace60Hz[] = [];
    let bestLapTime = Infinity;
    let bestLapIdx = -1;

    for (let segIdx = 0; segIdx < sortedRawLaps.length; segIdx++) {
      const bucket = sortedRawLaps[segIdx];
      if (bucket.rows.length < 10) continue;
      const lapNumber = lapNumbers[segIdx];
      const rows = bucket.rows;
      const last = rows[rows.length - 1];
      const first = rows[0];
      const coveragePct =
        segCoverageBySeg.get(bucket) ??
        (trackLengthM > 0 ? computeLapCoveragePct(rows.map((r) => r.d), trackLengthM) : 100);
      const lapTimeS = lastLapHintBySeg.get(bucket) ?? round3(Math.max(0, bucket.maxT));
      const plausibleTime =
        trackLengthM <= 500 || isPhysicallyPlausibleLapTime(lapTimeS, trackLengthM, simInfo.sim);
      const isPartial = coveragePct < 95 || !plausibleTime;
      const anyInvalid = rows.some((r) => r.invalid);
      const isValid = !isPartial && !anyInvalid && lapTimeS > 10;

      const full = createEmptyFullLapTrace(lapNumber, sampleRateHz, caps);
      if (hasClutchCol && !full.clt) full.clt = [];
      let reconX: number[] | null = null;
      let reconY: number[] | null = null;
      if (!hasGps) {
        const res = reconstructTrackMapXY(
          rows.map((r) => r.spd),
          rows.map((r) => r.gy),
          null,
          rows.map((r) => r.t),
          !isPartial
        );
        reconX = res.x;
        reconY = res.y;
      }

      let maxSpd = 0;
      let tyreTempSum = 0;
      let tyreTempCount = 0;
      let maxTyreTemp = 0;
      const tracePoints: TracePoint[] = [];

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const thr = Math.max(0, Math.min(100, r.thr * thrScale));
        const brk = Math.max(0, Math.min(100, r.brk * brkScale));
        const hb = Math.max(0, Math.min(100, r.hb * hbScale));
        const clt = invertClutch
          ? Math.max(0, Math.min(100, (1 - (cltIs0To100 ? r.cltRaw / 100 : r.cltRaw)) * 100))
          : Math.max(0, Math.min(100, cltIs0To100 ? r.cltRaw : r.cltRaw * 100));
        const gx = invertGx ? -r.gxRaw : r.gxRaw;
        const xVal = reconX ? reconX[i] : r.x;
        const yVal = reconY ? reconY[i] : r.y;
        const yawDeg = r.yaw * slipAngleScale;

        full.d.push(round1(r.d));
        full.t.push(round3(r.t));
        full.spd.push(round1(r.spd));
        full.thr.push(round1(thr));
        full.brk.push(round1(brk));
        full.str.push(round3(r.str));
        full.g.push(r.g);
        full.rpm.push(r.rpm);
        full.ers.push(0);
        full.ers_mode.push(0);
        full.aero.push(0);
        full.ot.push(0);
        full.gx.push(round2(gx));
        full.gy.push(round2(r.gy));
        full.x.push(round1(xVal));
        full.y.push(round1(yVal));

        for (let w = 0; w < 4; w++) {
          full.slip[w].push(round3(r.slip[w]));
          full.tyre_t[w].push(round1(r.tyreT[w]));
          // Encode kerb vibration as subtle terrain=1 when kerb_vibr > 0.025 and terrain col absent
          const kerbBit = hasTerrainVary ? r.terrain[w] : Math.abs(r.kerbVibr) > 0.025 ? 1 : 0;
          full.terrain[w].push(kerbBit);
          if (r.tyreT[w] > 10 && r.tyreT[w] < 250) {
            tyreTempSum += r.tyreT[w];
            tyreTempCount++;
            if (r.tyreT[w] > maxTyreTemp) maxTyreTemp = r.tyreT[w];
          }
        }

        if (full.clt) full.clt.push(round1(clt));
        if (full.hb) full.hb.push(round1(hb));
        if (full.abs) full.abs.push(round2(r.abs));
        if (full.tc) full.tc.push(round2(r.tc));
        if (full.z) full.z.push(round1(r.z));
        if (full.yaw) full.yaw.push(round1(yawDeg));
        if (full.gz) full.gz.push(round2(r.gz));
        if (full.tyre_p) {
          for (let w = 0; w < 4; w++) full.tyre_p[w].push(round1(r.tyreP[w] * pressScale));
        }
        if (full.brake_t) {
          for (let w = 0; w < 4; w++) full.brake_t[w].push(round1(r.brakeT[w]));
        }
        if (full.susp) {
          for (let w = 0; w < 4; w++) full.susp[w].push(round1(r.susp[w] * suspScale));
        }
        if (full.extra_channels) {
          for (const ec of extraChannels) {
            full.extra_channels[ec.key].push(round2(r.extra[ec.key] ?? 0));
          }
        }

        if (r.spd > maxSpd) maxSpd = r.spd;

        const isHi =
          brk >= 5 ||
          Math.abs(r.str) >= 0.08 ||
          r.abs > 0.01 ||
          r.tc > 0.01 ||
          Math.abs(r.gy) >= 0.9 ||
          (i > 0 && r.g !== rows[i - 1].g)
            ? 1
            : 0;

        const avgPsi =
          caps.has_tyre_pressures && r.tyreP.some((p) => p > 0)
            ? round1(((r.tyreP[0] + r.tyreP[1] + r.tyreP[2] + r.tyreP[3]) / 4) * pressScale)
            : undefined;
        const avgBt =
          caps.has_brake_temps && r.brakeT.some((b) => b > 0)
            ? round1((r.brakeT[0] + r.brakeT[1] + r.brakeT[2] + r.brakeT[3]) / 4)
            : undefined;
        const extraPt: Record<string, number> = {};
        for (const ec of extraChannels) {
          if (r.extra[ec.key] !== undefined) extraPt[ec.key] = round2(r.extra[ec.key]);
        }

        tracePoints.push({
          d: round1(r.d),
          t: round3(r.t),
          spd: round1(r.spd),
          thr: round1(thr),
          brk: round1(brk),
          str: round3(r.str),
          g: r.g,
          rpm: r.rpm,
          ers: 0,
          aero: 0,
          ot: 0,
          gx: round2(gx),
          gy: round2(r.gy),
          x: round1(xVal),
          y: round1(yVal),
          hi: isHi,
          ...(caps.has_clutch ? { clt: round1(clt) } : {}),
          ...(caps.has_handbrake ? { hb: round1(hb) } : {}),
          ...(caps.has_abs_tc_channels ? { abs: round2(r.abs), tc: round2(r.tc) } : {}),
          ...(caps.has_elevation ? { z: round1(r.z) } : {}),
          ...(caps.has_yaw ? { yaw: round1(yawDeg) } : {}),
          ...(caps.has_suspension || caps.has_elevation ? { gz: round2(r.gz) } : {}),
          ...(avgPsi !== undefined ? { tp: avgPsi } : {}),
          ...(avgBt !== undefined ? { bt: avgBt } : {}),
          ...(Object.keys(extraPt).length > 0 ? { extra: extraPt } : {}),
        });
      }

      full.sample_count = full.d.length;
      const inputMetrics = computeLapInputMetricsFrom60Hz(full);
      const discMetrics = computeLapDisciplineMetrics(full, caps, discipline, trackLengthM);
      const corners = detectLapCorners60Hz(full, trackLengthM, trackCity, {
        discipline,
        capabilities: caps,
      });

      const compound =
        rainStatusMax >= 2 || (isAcc && last.compoundCode === 1)
          ? "Wet"
          : isAcc
            ? "Dry Slick"
            : last.compoundCode >= 0
              ? `Compound ${last.compoundCode}`
              : "Unknown";

      const lapSummary: LapSummary = {
        lap_number: lapNumber,
        lap_time_s: lapTimeS,
        is_valid: isValid,
        is_partial: isPartial,
        is_best: false,
        coverage_pct: coveragePct,
        compound,
        tyre_age: last.tyreAge,
        fuel_start_kg: round2(first.fuel),
        fuel_end_kg: round2(last.fuel),
        wear_fl_pct: round1(Math.max(0, Math.min(100, last.tyreW[0] * tyreWearScale))),
        wear_fr_pct: round1(Math.max(0, Math.min(100, last.tyreW[1] * tyreWearScale))),
        wear_rl_pct: round1(Math.max(0, Math.min(100, last.tyreW[2] * tyreWearScale))),
        wear_rr_pct: round1(Math.max(0, Math.min(100, last.tyreW[3] * tyreWearScale))),
        max_speed_kph: round1(maxSpd),
        avg_tyre_temp_c: tyreTempCount > 0 ? round1(tyreTempSum / tyreTempCount) : 0,
        max_tyre_temp_c: round1(maxTyreTemp),
        ers_end_pct: 0,
        pos_end: last.pos,
        lockup_events: corners.filter((c) => (c.lockup_wheels?.length ?? 0) > 0).length,
        wheelspin_events: corners.filter((c) => (c.wheelspin_wheels?.length ?? 0) > 0).length,
        corner_metrics: corners,
        input_metrics: inputMetrics,
        discipline_metrics: discMetrics,
      };

      if (isValid && lapTimeS < bestLapTime) {
        bestLapTime = lapTimeS;
        bestLapIdx = laps.length;
      }

      laps.push(lapSummary);
      traces.push({ lap_number: lapNumber, points: downsampleLapTrace(tracePoints, 650) });
      fullLaps60Hz.push(full);
    }

    if (bestLapIdx >= 0) laps[bestLapIdx].is_best = true;

    const setup: Record<string, string> = {};
    if (lastTcLvl >= 0) setup["TC Level"] = String(lastTcLvl);
    if (lastTcCutLvl >= 0) setup["TC Cut"] = String(lastTcCutLvl);
    if (lastAbsLvl >= 0) setup["ABS Level"] = String(lastAbsLvl);
    if (lastEngineMap >= 0) setup["Engine Map"] = String(lastEngineMap);
    if (lastBrakeBias >= 0) {
      setup["Brake Bias"] = `${round1(lastBrakeBias <= 1 ? lastBrakeBias * 100 : lastBrakeBias)}%`;
    }
    if (lastFrontPad >= 0) setup["Front Brake Pads"] = ACC_PAD_LABELS[lastFrontPad] ?? `Pad ${lastFrontPad + 1}`;
    if (lastRearPad >= 0) setup["Rear Brake Pads"] = ACC_PAD_LABELS[lastRearPad] ?? `Pad ${lastRearPad + 1}`;
    if (lastTyreSet >= 0) setup["Tyre Set"] = String(lastTyreSet);

    const assists: Record<string, string> = {};
    if (autoShifterCount > 0) {
      assists["Gearbox"] = autoShifterSum / autoShifterCount >= 0.5 ? "Auto" : "Manual";
    }
    if (aidStability >= 0) assists["Stability Control"] = `${Math.round(aidStability <= 1 ? aidStability * 100 : aidStability)}%`;
    if (aidClutch >= 0) assists["Auto Clutch"] = aidClutch > 0 ? "On" : "Off";
    if (aidBlip >= 0) assists["Auto Blip"] = aidBlip > 0 ? "On" : "Off";
    if (aidLine >= 0) assists["Ideal Line"] = aidLine > 0 ? "On" : "Off";
    if (isAcc) assists["Factory ABS/TC"] = "Car Electronics (Race Legal)";

    const constantGroups: Record<string, Record<string, string>> = {};
    if (Object.keys(autoConstants).length > 0) {
      constantGroups["Auto-Discovered Parameters"] = autoConstants;
    }

    // Post-lap race-state analysis using finalized trackLengthM & lap summaries
    const totalDrivingTimeS = round1(
      laps.reduce((s, l) => s + l.lap_time_s, 0) + raceStartSeparateTimeS
    );

    let refueledMidSession = false;
    for (let i = 1; i < laps.length; i++) {
      if (laps[i - 1].fuel_end_kg > 0 && laps[i].fuel_start_kg - laps[i - 1].fuel_end_kg >= 4) {
        refueledMidSession = true;
        break;
      }
    }
    if (!refueledMidSession) {
      for (const b of sortedRawLaps) {
        for (let i = 1; i < b.rows.length; i++) {
          if (b.rows[i - 1].fuel > 0 && b.rows[i].fuel - b.rows[i - 1].fuel >= 4) {
            refueledMidSession = true;
            break;
          }
        }
        if (refueledMidSession) break;
      }
    }

    const startBandM = Math.max(150, trackLengthM * 0.05);
    const lap1Row = sortedRawLaps[0]?.rows.find(
      (r) => r.pitStatus === 0 && r.d >= 0 && r.d <= startBandM
    );
    const lap1StartSpeed = lap1Row?.spd ?? 0;

    const flyingStartSpeeds: number[] = [];
    for (let i = 1; i < sortedRawLaps.length; i++) {
      const prevRows = sortedRawLaps[i - 1].rows;
      if (prevRows.length > 0 && prevRows[prevRows.length - 1].pitStatus > 0) continue;
      const startRow = sortedRawLaps[i].rows.find(
        (r) => r.pitStatus === 0 && r.d >= 0 && r.d <= startBandM
      );
      if (startRow && startRow.spd > 0) flyingStartSpeeds.push(startRow.spd);
    }
    const flyingStartSpeed = medianOf(flyingStartSpeeds);

    const rollingStartDetected = Boolean(
      startAiControl ||
        startPitLimiterOnTrack ||
        (lap1StartSpeed > 0 &&
          flyingStartSpeed >= 150 &&
          lap1StartSpeed < 130 &&
          lap1StartSpeed <= flyingStartSpeed * 0.72) ||
        (sortedRawLaps.length === 1 &&
          lap1StartSpeed > 0 &&
          lap1StartSpeed < 95 &&
          maxSpeedObserved > 160 &&
          maxPos > 1)
    );

    // Mid-lap overtake detection & debounced race position events
    let midLapPosGains = 0;
    const candidatePosEvents: TelemetryEvent[] = [];
    let lastPosEvLap = -1;
    let lastPosEvTime = -10;
    let lastEmittedPos = firstPos;

    for (let bIdx = 0; bIdx < sortedRawLaps.length; bIdx++) {
      const b = sortedRawLaps[bIdx];
      const lapNumber = segToLapNumber.get(b) ?? lapNumbers[bIdx];
      let stablePos = 0;
      let pendingPos = 0;
      let pendingCount = 0;
      let lastGainTime = -10;
      for (const r of b.rows) {
        if (r.pos <= 0 || r.pitStatus > 0) continue;
        if (
          r.pos !== lastEmittedPos &&
          lastEmittedPos > 0 &&
          (lapNumber !== lastPosEvLap || r.t - lastPosEvTime >= 2)
        ) {
          const dir = r.pos < lastEmittedPos ? "gained" : "lost";
          candidatePosEvents.push({
            lap: lapNumber,
            distance_m: Math.round(r.d),
            lap_time_s: round2(r.t),
            category: "POSITION",
            message: `Position ${dir}: P${lastEmittedPos} -> P${r.pos}`,
          });
          lastEmittedPos = r.pos;
          lastPosEvLap = lapNumber;
          lastPosEvTime = r.t;
        }
        const inMidLap = r.d > 250 && (trackLengthM <= 0 || r.d < trackLengthM - 250);
        if (!inMidLap) {
          stablePos = r.pos;
          pendingPos = 0;
          pendingCount = 0;
          continue;
        }
        if (stablePos === 0) {
          stablePos = r.pos;
          continue;
        }
        if (r.pos < stablePos) {
          if (r.pos === pendingPos) pendingCount++;
          else {
            pendingPos = r.pos;
            pendingCount = 1;
          }
          if (pendingCount >= 3 && (lastGainTime < 0 || r.t - lastGainTime >= 2)) {
            midLapPosGains++;
            stablePos = r.pos;
            pendingPos = 0;
            pendingCount = 0;
            lastGainTime = r.t;
          }
        } else {
          stablePos = r.pos;
          pendingPos = 0;
          pendingCount = 0;
        }
      }
    }

    const hasPitWinCols = idxPitWinStart >= 0 && idxPitWinEnd >= 0;
    let pitWinStartSec: number | null = null;
    let pitWinEndSec: number | null = null;
    if (hasPitWinCols && pitWinStartRaw !== null && pitWinEndRaw !== null) {
      const scale = pitWinEndRaw > 20000 ? 0.001 : 1;
      pitWinStartSec = pitWinStartRaw * scale;
      pitWinEndSec = pitWinEndRaw * scale;
    }
    const pitWindowConfigured =
      hasPitWinCols &&
      pitWinStartSec !== null &&
      pitWinEndSec !== null &&
      pitWinStartSec >= 0 &&
      pitWinEndSec > pitWinStartSec;

    const firstLapStartFuel = laps[0]?.fuel_start_kg ?? 0;
    const allLapsSameStartFuel =
      laps.length >= 2 &&
      firstLapStartFuel > 0 &&
      laps.every((l) => l.fuel_start_kg > 0 && Math.abs(l.fuel_start_kg - firstLapStartFuel) < 0.25);

    const classification = classifyAccSrtSession({
      isAcc,
      sim: simInfo.sim,
      filename: file.name,
      gameModeCode,
      gameModeRawStr,
      sawRaceStartFlag,
      hadRaceOnlyPenalty,
      mandatoryPitFlippedToDone,
      missingPitsDecremented,
      rollingStartDetected,
      sawGreenStartFlag,
      midLapPosGains,
      pitLaneVisits,
      maxMissingPits,
      pitWindowConfigured,
      refueledMidSession,
      totalDrivingTimeS,
      lapCount: laps.length,
      maxPos,
      hasFuelPositive,
      firstLapStartFuel,
      allLapsSameStartFuel,
      lap1StartSpeed,
      networkGame,
      penaltiesEnabled,
    });

    const sessionType = classification.sessionType;
    const modeLabel = classification.gameModeLabel;
    const isRace = isRaceSessionType(sessionType);

    if (isRace && candidatePosEvents.length > 0) {
      events.push(...candidatePosEvents);
    }
    events.sort(
      (a, b) => a.lap - b.lap || a.lap_time_s - b.lap_time_s || a.distance_m - b.distance_m
    );

    const dsqSummary =
      dsqReasons.size > 0
        ? [...dsqReasons].join("; ")
        : sawBlackFlag
          ? "Black flag"
          : "Disqualified";

    let completionStatus: string;
    if (!isRace) {
      if (wasDisqualified || sawBlackFlag) {
        completionStatus = `Non-Race Session (${modeLabel}) — Disqualified (${dsqSummary})`;
      } else if (sawCheckeredFlag) {
        completionStatus = `Non-Race Session (${modeLabel}) — Session Timer Ended (Checkered Flag Observed; NOT a race finish)`;
      } else {
        completionStatus = `Non-Race Session (${modeLabel}) — Practice/Qualifying/Stint Only (NOT a race finish)`;
      }
    } else if (wasDisqualified || sawBlackFlag) {
      completionStatus = `Disqualified (DSQ: ${dsqSummary}) — Did NOT Finish Classified`;
    } else if (sawCheckeredFlag && lastMissingPits > 0) {
      completionStatus = `Checkered Flag Observed — WARNING: ${lastMissingPits} Mandatory Pit Stop(s) Unserved (DSQ Risk)`;
    } else if (sawCheckeredFlag) {
      completionStatus = "Race Finished (Checkered Flag Observed)";
    } else if (lastMissingPits > 0) {
      completionStatus = `Incomplete / Did Not Finish — No Checkered Flag Observed & ${lastMissingPits} Mandatory Pit Stop(s) Unserved (SRT discards incomplete final laps)`;
    } else {
      completionStatus =
        "Unconfirmed / Likely Incomplete — No Checkered Flag Observed (SRT discards incomplete final laps if retired/quit early — verify with driver)";
    }

    const completeLapCount = laps.filter((l) => !l.is_partial).length;
    const partialLapCount = laps.length - completeLapCount;
    const lapBreakdown =
      partialLapCount > 0
        ? `${completeLapCount} complete lap${completeLapCount === 1 ? "" : "s"}, ${partialLapCount} partial`
        : `${completeLapCount} complete lap${completeLapCount === 1 ? "" : "s"}`;

    const sessionRules: Record<string, string> = {
      "Session Type": `${sessionType} (${modeLabel})`,
      "Completion Status": completionStatus,
      "Recorded Driving Time": `${formatDurationHuman(totalDrivingTimeS)} (${lapBreakdown}; SRT omits out-laps & incomplete laps)`,
      "Classification Basis": classification.reason,
    };

    if (idxFlags >= 0) {
      sessionRules["Checkered Flag"] = sawCheckeredFlag ? "Observed" : "Not Observed";
      if (sawWhiteFlag) sessionRules["White Flag (Final Lap)"] = "Observed";
    }

    if (isRace && (firstPos > 0 || lastPos > 0)) {
      const startP = firstPos || lastPos;
      const endP = lastPos || firstPos;
      sessionRules["Position Context"] =
        sawCheckeredFlag && !wasDisqualified && !sawBlackFlag
          ? `Start P${startP} -> Checkered Flag P${endP}`
          : `Start P${startP} -> Last Recorded Lap P${endP} (NOT confirmed finish)`;
    } else if (!isRace && lastPos > 0) {
      sessionRules["Position Context"] = `Timing Sheet Rank P${lastPos} (fastest-lap leaderboard only — NOT a race finish)`;
    }

    if (isRace && (idxMissingPits >= 0 || idxMandatoryPit >= 0)) {
      if (mandatoryPitDone || (initialMissingPits >= 1 && lastMissingPits === 0)) {
        sessionRules["Mandatory Pit Stop"] = "Completed";
      } else if (lastMissingPits > 0) {
        sessionRules["Mandatory Pit Stop"] = `${lastMissingPits} remaining (NOT served)`;
      } else {
        sessionRules["Mandatory Pit Stop"] = "None required";
      }
    }

    if (isRace && pitWindowConfigured && pitWinStartSec !== null && pitWinEndSec !== null) {
      sessionRules["Pit Window"] = `${formatDurationHuman(pitWinEndSec - pitWinStartSec)} window (${formatDurationHuman(pitWinStartSec)}–${formatDurationHuman(pitWinEndSec)})`;
    }

    if (pitLaneVisits > 0 || tyreSetChanges > 0) {
      sessionRules["Pit Stops Recorded"] = `${pitLaneVisits} pit lane visit(s)${tyreSetChanges > 0 ? `, ${tyreSetChanges} tyre set change(s)` : ""}`;
    }

    if (wasDisqualified || sawBlackFlag || maxPenaltySec > 0 || penaltyLabelsSeen.size > 0) {
      const parts: string[] = [];
      if (wasDisqualified || sawBlackFlag) parts.push(`DSQ (${dsqSummary})`);
      for (const lbl of penaltyLabelsSeen) {
        if (!parts.some((p) => p.includes(lbl))) parts.push(lbl);
      }
      if (maxPenaltySec > 0) parts.push(`Max time penalty: ${round1(maxPenaltySec)}s`);
      sessionRules["Penalties / DSQ"] = parts.join(" | ");
    } else if (idxPenaltyType >= 0 || idxPenalties >= 0) {
      sessionRules["Penalties / DSQ"] = "None";
    }

    if (idxNetworkGame >= 0 && networkGame >= 0) {
      sessionRules["Session Mode"] = networkGame === 1 ? "Multiplayer" : "Single Player";
    }

    constantGroups["Session & Rules"] = sessionRules;

    const validCount = laps.filter((l) => l.is_valid).length;
    const basePayload: Omit<ParsedSessionPayload, "preamble_text"> = {
      sim: simInfo.sim,
      game_display_name: simInfo.display,
      filename: file.name,
      car_id: carDisplay,
      track_raw: trackIdRaw || trackCity,
      track_city: trackCity,
      track_length_m: trackLengthM,
      regulation_year: simInfo.regYear,
      discipline,
      car_class: carClass || undefined,
      session_format: "circuit",
      surface_type: surfaceType,
      sample_rate_hz: sampleRateHz,
      capabilities: caps,
      session_type: sessionType,
      session_confidence: classification.confidence,
      session_reason: `${classification.reason} · ${validRows}/${totalRows} valid rows @ ${sampleRateHz} Hz`,
      game_mode_label: modeLabel,
      recorded_at: simInfo.recordedAt,
      weather: weatherStr,
      track_temp_c: trackTempC,
      air_temp_c: airTempC,
      best_lap_s: bestLapIdx >= 0 ? bestLapTime : null,
      valid_lap_count: validCount,
      total_lap_count: laps.length,
      constant_groups: constantGroups,
      assists,
      setup,
      events,
      laps,
      traces,
      trace_resolution: "60hz",
      source_file_size: totalBytes,
    };

    return {
      payload: { ...basePayload, preamble_text: buildSessionPreamble(basePayload) },
      fullLaps60Hz,
    };
  }
}
