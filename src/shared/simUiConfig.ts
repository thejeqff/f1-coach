import { formatSimShortName } from "./disciplineReferenceData";
import {
  inferSessionCapabilities,
  type LapSummary,
  type RacingDiscipline,
  type SessionCapabilities,
  type SessionFormat,
  type SurfaceType,
  type TracePoint,
} from "./types";

export type AeroDisplayMode = "none" | "drs" | "active_aero";

export type BrowserTypeFilter =
  | "ALL"
  | "GP"
  | "RACE"
  | "SPRINT"
  | "QUALI"
  | "PRACTICE"
  | "STAGE"
  | "TIME TRIAL";

export type TrackMapReadoutMode = "ers" | "abs_tc" | "elevation" | "rpm" | "throttle";

export type StatCardId =
  | "top_speed"
  | "tyre_temp"
  | "hot_psi"
  | "tyre_wear"
  | "abs_tc"
  | "max_brake_temp"
  | "ers_end"
  | "fuel"
  | "handbrake"
  | "jumps"
  | "elevation"
  | "slip_angle"
  | "lockups_spin"
  | "pedal_overlap"
  | "coast_time";

export interface SimUiProfile {
  hasRegulationYear: boolean;
  regulationLabel: string;
  regulationBadgeSuffix: string;
  regulationOptions: string[];
  supportsActiveAero: boolean;
  sessionTypes: string[];
  allowedFormats: SessionFormat[];
  allowedSurfaces: SurfaceType[];
  showCarClass: boolean;
}

export interface KnownSimOption {
  sim: string;
  label: string;
  displayName: string;
  defaultDiscipline: RacingDiscipline;
  defaultFormat: SessionFormat;
  defaultSurface: SurfaceType;
}

export const KNOWN_SIM_OPTIONS: KnownSimOption[] = [
  {
    sim: "ea_f1",
    label: "EA Sports F1",
    displayName: "EA Sports F1",
    defaultDiscipline: "formula",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "acc",
    label: "Assetto Corsa Competizione (ACC)",
    displayName: "Assetto Corsa Competizione",
    defaultDiscipline: "gt",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "ac",
    label: "Assetto Corsa (AC)",
    displayName: "Assetto Corsa",
    defaultDiscipline: "road",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "ace",
    label: "Assetto Corsa EVO",
    displayName: "Assetto Corsa EVO",
    defaultDiscipline: "other",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "ea_wrc",
    label: "EA Sports WRC",
    displayName: "EA Sports WRC",
    defaultDiscipline: "rally",
    defaultFormat: "stage",
    defaultSurface: "gravel",
  },
  {
    sim: "rbr",
    label: "Richard Burns Rally (RBR)",
    displayName: "Richard Burns Rally",
    defaultDiscipline: "rally",
    defaultFormat: "stage",
    defaultSurface: "gravel",
  },
  {
    sim: "ams2",
    label: "Automobilista 2 (AMS2)",
    displayName: "Automobilista 2",
    defaultDiscipline: "other",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "iracing",
    label: "iRacing",
    displayName: "iRacing",
    defaultDiscipline: "other",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "lmu",
    label: "Le Mans Ultimate (LMU)",
    displayName: "Le Mans Ultimate",
    defaultDiscipline: "prototype",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "rf2",
    label: "rFactor 2",
    displayName: "rFactor 2",
    defaultDiscipline: "other",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "pc2",
    label: "Project CARS 2",
    displayName: "Project CARS 2",
    defaultDiscipline: "other",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
  {
    sim: "gt7",
    label: "Gran Turismo 7 (GT7)",
    displayName: "Gran Turismo 7",
    defaultDiscipline: "other",
    defaultFormat: "circuit",
    defaultSurface: "tarmac",
  },
];

const CIRCUIT_SESSION_TYPES = ["PRACTICE", "QUALIFYING", "RACE", "SPRINT", "HOTLAP", "TIME TRIAL"];
const CIRCUIT_SURFACES: SurfaceType[] = ["tarmac", "wet_tarmac"];
const RALLY_SURFACES: SurfaceType[] = ["tarmac", "wet_tarmac", "gravel", "snow", "mixed"];

export const SIM_UI_PROFILES: Record<string, SimUiProfile> = {
  ea_f1: {
    hasRegulationYear: true,
    regulationLabel: "Regulation Year",
    regulationBadgeSuffix: "Regs",
    regulationOptions: ["2027", "2026", "2025", "2024"],
    supportsActiveAero: true,
    sessionTypes: [
      "GP",
      "SPRINT",
      "Q",
      "Q1",
      "Q2",
      "Q3",
      "SQ",
      "SQ1",
      "SQ2",
      "SQ3",
      "FP",
      "FP1",
      "FP2",
      "FP3",
      "TIME TRIAL",
    ],
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: false,
  },
  acc: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: [
      "PRACTICE",
      "QUALIFYING",
      "SPRINT",
      "RACE",
      "SUPERPOLE",
      "HOTLAP",
      "HOTSTINT",
      "TIME ATTACK",
      "TIME TRIAL",
    ],
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
  ea_wrc: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: ["STAGE", "SHAKEDOWN", "TIME TRIAL"],
    allowedFormats: ["stage"],
    allowedSurfaces: RALLY_SURFACES,
    showCarClass: true,
  },
  rbr: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: ["STAGE", "SHAKEDOWN", "TIME TRIAL"],
    allowedFormats: ["stage"],
    allowedSurfaces: RALLY_SURFACES,
    showCarClass: true,
  },
  ac: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: CIRCUIT_SESSION_TYPES,
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
  ace: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: CIRCUIT_SESSION_TYPES,
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
  ams2: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: CIRCUIT_SESSION_TYPES,
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
  iracing: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: CIRCUIT_SESSION_TYPES,
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
  lmu: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: CIRCUIT_SESSION_TYPES,
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
  rf2: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: CIRCUIT_SESSION_TYPES,
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
  pc2: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: CIRCUIT_SESSION_TYPES,
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
  gt7: {
    hasRegulationYear: false,
    regulationLabel: "",
    regulationBadgeSuffix: "",
    regulationOptions: [],
    supportsActiveAero: false,
    sessionTypes: CIRCUIT_SESSION_TYPES,
    allowedFormats: ["circuit"],
    allowedSurfaces: CIRCUIT_SURFACES,
    showCarClass: true,
  },
};

export const GENERIC_CIRCUIT_UI_PROFILE: SimUiProfile = {
  hasRegulationYear: false,
  regulationLabel: "",
  regulationBadgeSuffix: "",
  regulationOptions: [],
  supportsActiveAero: false,
  sessionTypes: CIRCUIT_SESSION_TYPES,
  allowedFormats: ["circuit", "stage"],
  allowedSurfaces: CIRCUIT_SURFACES,
  showCarClass: true,
};

export const GENERIC_STAGE_UI_PROFILE: SimUiProfile = {
  hasRegulationYear: false,
  regulationLabel: "",
  regulationBadgeSuffix: "",
  regulationOptions: [],
  supportsActiveAero: false,
  sessionTypes: ["STAGE", "SHAKEDOWN", "TIME TRIAL"],
  allowedFormats: ["circuit", "stage"],
  allowedSurfaces: RALLY_SURFACES,
  showCarClass: true,
};

export interface ExtraChannelOption {
  id: string;
  label: string;
  color: string;
}

export interface Panel4LegendItem {
  label: string;
  colorClass: string;
}

export interface ResolvedSimUiConfig {
  effectiveSim: string;
  simShort: string;
  capabilities: SessionCapabilities;
  unitLabel: "Lap" | "Run";
  hasRegulationYear: boolean;
  regYearBadgeText: string | null;
  sessionHeaderTag: string;
  chatContextTag: string;
  editForm: {
    sessionTypes: string[];
    showRegulationYear: boolean;
    regulationLabel: string;
    regulationOptions: string[];
    showSessionFormat: boolean;
    allowedFormats: SessionFormat[];
    allowedSurfaces: SurfaceType[];
    showCarClass: boolean;
  };
  charts: {
    maxGear: number;
    showClutch: boolean;
    showHandbrake: boolean;
    hasRpmData: boolean;
    hasSteerData: boolean;
    hasTpData: boolean;
    hasBtData: boolean;
    hasGForceData: boolean;
    aeroMode: AeroDisplayMode;
    panel4: {
      title: string;
      legendItems: Panel4LegendItem[];
      maxGear: number;
      showErs: boolean;
      showAero: boolean;
      aeroLabel: string;
      aeroShortLabel: string;
      showOvertake: boolean;
      showAbsTc: boolean;
      showElevation: boolean;
      showSteeringFallback: boolean;
      showRpmFallback: boolean;
    };
    extraChannelOptions: ExtraChannelOption[];
  };
  trackMapReadout: TrackMapReadoutMode;
  quickPrompts: string[];
}

export interface SimUiSessionInput {
  sim?: string;
  game_display_name?: string;
  filename?: string;
  discipline?: RacingDiscipline | string;
  session_format?: SessionFormat | string;
  surface_type?: SurfaceType | string;
  car_class?: string;
  regulation_year?: string;
  session_type?: string;
  capabilities?: Partial<SessionCapabilities> | null;
}

export function resolveEffectiveSim(
  sim?: string | null,
  discipline?: string | null,
  filename?: string | null,
  gameDisplayName?: string | null
): string {
  const s = (sim || "").trim().toLowerCase();
  const fn = (filename || "").toLowerCase();
  const gdn = (gameDisplayName || "").toLowerCase();

  if (s === "acc" || s === "acc_srt" || s === "assetto_corsa_competizione") {
    return "acc";
  }

  const isDefaultOrLegacySim =
    s === "" || s === "ea_f1" || s === "generic" || s === "srt_other";

  if (
    isDefaultOrLegacySim &&
    (/^acc[-_]/i.test(fn) ||
      gdn.includes("assetto corsa competizione") ||
      /\bacc\b/.test(gdn))
  ) {
    return "acc";
  }

  if (s === "ea_f1" && discipline && discipline !== "formula") {
    if (discipline === "gt") return "acc";
    if (discipline === "rally") return "ea_wrc";
    return "generic";
  }

  if (s === "ea_f1" && fn.endsWith(".ld")) {
    return "motec";
  }

  return s || "generic";
}

export function resolveBaseSimUiProfile(
  sim?: string | null,
  discipline?: string | null,
  sessionFormat?: string | null,
  filename?: string | null,
  gameDisplayName?: string | null
): SimUiProfile {
  const effectiveSim = resolveEffectiveSim(sim, discipline, filename, gameDisplayName);
  if (SIM_UI_PROFILES[effectiveSim]) {
    return SIM_UI_PROFILES[effectiveSim];
  }
  const disc = (discipline || "").toLowerCase();
  const fmt = (sessionFormat || "").toLowerCase();
  if (disc === "rally" || fmt === "stage") {
    return GENERIC_STAGE_UI_PROFILE;
  }
  return GENERIC_CIRCUIT_UI_PROFILE;
}

export function formatSessionTypeLabel(sessionType?: string | null): string {
  const raw = (sessionType || "").trim();
  if (!raw) return "SESSION";
  return raw.replace(/_/g, " ").replace(/\s+/g, " ").toUpperCase();
}

export function matchesBrowserTypeFilter(
  sessionType: string,
  filter: BrowserTypeFilter
): boolean {
  if (filter === "ALL") return true;
  const st = formatSessionTypeLabel(sessionType);
  if (filter === "QUALI") {
    return (
      st === "Q" ||
      st === "QUALI" ||
      st === "QUALIFYING" ||
      st === "SUPERPOLE" ||
      st === "HOTLAP SUPERPOLE" ||
      /^Q\d/.test(st) ||
      /^SQ/.test(st)
    );
  }
  if (filter === "PRACTICE") {
    return (
      st === "FP" ||
      /^FP\d/.test(st) ||
      st === "PRACTICE" ||
      st === "SHAKEDOWN" ||
      st === "WARMUP" ||
      st === "TEST"
    );
  }
  if (filter === "TIME TRIAL") {
    return (
      st === "TIME TRIAL" ||
      st === "HOTLAP" ||
      st === "HOTSTINT" ||
      st === "TIME ATTACK"
    );
  }
  return st === filter;
}

const BROWSER_FILTER_ORDER: Array<{ id: BrowserTypeFilter; label: string }> = [
  { id: "GP", label: "GP" },
  { id: "RACE", label: "Race" },
  { id: "SPRINT", label: "Sprint" },
  { id: "QUALI", label: "Quali" },
  { id: "PRACTICE", label: "Practice" },
  { id: "STAGE", label: "Stage" },
  { id: "TIME TRIAL", label: "Time Trial" },
];

export function getAvailableBrowserTypeFilters(
  sessions: ReadonlyArray<{ session_type: string }>
): Array<{ id: BrowserTypeFilter; label: string }> {
  const available = BROWSER_FILTER_ORDER.filter((f) =>
    sessions.some((s) => matchesBrowserTypeFilter(s.session_type, f.id))
  );
  return [{ id: "ALL", label: "All Types" }, ...available];
}

function pointsHaveSignal(
  points: TracePoint[] | undefined,
  predicate: (p: TracePoint) => boolean
): boolean {
  if (!points || points.length === 0) return false;
  for (let i = 0; i < points.length; i++) {
    if (predicate(points[i])) return true;
  }
  return false;
}

function buildQuickPrompts(
  session: SimUiSessionInput,
  caps: SessionCapabilities,
  aeroLabel: string,
  unitLabel: "Lap" | "Run"
): string[] {
  const disc = (session.discipline || "").toLowerCase();
  const unitLower = unitLabel.toLowerCase();

  if (disc === "gt" || resolveEffectiveSim(session.sim, session.discipline, session.filename, session.game_display_name) === "acc") {
    const checks: string[] = [];
    if (caps.has_abs_tc_channels) checks.push("ABS/TC intervention %");
    if (caps.has_tyre_pressures) checks.push("hot tyre PSI");
    if (caps.has_brake_temps) checks.push("brake temps");
    if (caps.has_tyre_temps && checks.length < 3) checks.push("tyre temps");
    const setupItems: string[] = ["bias"];
    if (caps.has_abs_tc_channels) setupItems.push("TC");
    if (caps.has_tyre_pressures) setupItems.push("pressures");

    return [
      "Debrief this GT stint — what went well and my top 2 focus areas?",
      checks.length > 0
        ? `Check my ${checks.join(", ")}.`
        : "How are my braking, pedal overlap, and corner exit traces looking?",
      `Compare my selected ${unitLower}s for trail braking and corner exit traction.`,
      `What setup tweak (${setupItems.join(", ")}) should I test next?`,
    ];
  }

  if (disc === "rally" || session.session_format === "stage") {
    const techItems: string[] = ["left-foot braking"];
    if (caps.has_handbrake) techItems.push("handbrake hairpins");
    if (caps.has_yaw) techItems.push("drift slip angles");

    return [
      "Debrief this stage run — where was my rhythm best and what can I tighten up?",
      `How do my ${techItems.join(", ")} look?`,
      caps.has_elevation
        ? "Analyze my corner entries, elevation changes, and pace consistency."
        : "Analyze my corner entries, braking points, and exit traction.",
      "Suggest one fun stage-consistency drill for my next run.",
    ];
  }

  const systemChecks: string[] = ["braking"];
  if (caps.has_tyre_temps) systemChecks.push("tyre temps");
  if (caps.has_ers) systemChecks.push("ERS usage");
  if (aeroLabel) systemChecks.push(aeroLabel.includes("X-Mode") ? "Active Aero" : "DRS");
  if (systemChecks.length < 3) systemChecks.push("pedal inputs");

  return [
    "Debrief this session — what went well and what are my top 2 focus areas?",
    `Compare my selected ${unitLower}s and tell me where I'm leaving the most time.`,
    `How are my ${systemChecks.join(", ")} looking?`,
    "Based on my current assists and goals, what's a fun next skill drill to try?",
  ];
}

export function resolveSimUiConfig(
  session: SimUiSessionInput,
  primaryPoints?: TracePoint[],
  comparePoints?: TracePoint[]
): ResolvedSimUiConfig {
  const effectiveSim = resolveEffectiveSim(
    session.sim,
    session.discipline,
    session.filename,
    session.game_display_name
  );
  const profile = resolveBaseSimUiProfile(
    session.sim,
    session.discipline,
    session.session_format,
    session.filename,
    session.game_display_name
  );
  const capabilities = inferSessionCapabilities({
    sim: session.sim,
    discipline: session.discipline,
    regulation_year: session.regulation_year,
    filename: session.filename,
    game_display_name: session.game_display_name,
    capabilities: session.capabilities,
  });

  const simShort = formatSimShortName(
    effectiveSim,
    effectiveSim === session.sim ? session.game_display_name : undefined
  );
  const unitLabel: "Lap" | "Run" = session.session_format === "stage" ? "Run" : "Lap";
  const regYear = (session.regulation_year || "").trim();
  const hasRegulationYear = profile.hasRegulationYear;
  const regYearBadgeText =
    hasRegulationYear && regYear ? `${regYear} ${profile.regulationBadgeSuffix}` : null;
  const typeLabel = formatSessionTypeLabel(session.session_type);
  const chatContextTag = hasRegulationYear && regYear ? `${simShort} ${regYear}` : simShort;
  const sessionHeaderTag = `${chatContextTag} ${typeLabel}`;

  // Edit modal lists (preserve any existing custom values)
  const sessionTypes = [...profile.sessionTypes];
  if (typeLabel && typeLabel !== "SESSION" && !sessionTypes.includes(typeLabel)) {
    sessionTypes.push(typeLabel);
  }
  const regulationOptions = [...profile.regulationOptions];
  if (hasRegulationYear && regYear && !regulationOptions.includes(regYear)) {
    regulationOptions.unshift(regYear);
  }
  const allowedFormats: SessionFormat[] = [...profile.allowedFormats];
  const currentFmt = (session.session_format === "stage" ? "stage" : "circuit") as SessionFormat;
  if (!allowedFormats.includes(currentFmt)) {
    allowedFormats.push(currentFmt);
  }
  const allowedSurfaces: SurfaceType[] = [...profile.allowedSurfaces];
  if (
    session.surface_type &&
    ["tarmac", "wet_tarmac", "gravel", "snow", "mixed"].includes(session.surface_type) &&
    !allowedSurfaces.includes(session.surface_type as SurfaceType)
  ) {
    allowedSurfaces.push(session.surface_type as SurfaceType);
  }

  // Runtime trace inspection
  const hasPoints = Boolean(primaryPoints && primaryPoints.length > 0);
  const hasAnyPoints = hasPoints || Boolean(comparePoints && comparePoints.length > 0);
  const hasClutchActivity =
    capabilities.has_clutch &&
    (hasAnyPoints
      ? pointsHaveSignal(primaryPoints, (p) => (p.clt ?? 0) >= 2) ||
        pointsHaveSignal(comparePoints, (p) => (p.clt ?? 0) >= 2)
      : true);
  const hasRpmData = !hasPoints || pointsHaveSignal(primaryPoints, (p) => p.rpm > 100);
  const hasSteerData = !hasPoints || pointsHaveSignal(primaryPoints, (p) => Math.abs(p.str) > 0.01);
  const hasTpData =
    capabilities.has_tyre_pressures &&
    (!hasPoints || pointsHaveSignal(primaryPoints, (p) => (p.tp ?? 0) > 1));
  const hasBtData =
    capabilities.has_brake_temps &&
    (!hasPoints || pointsHaveSignal(primaryPoints, (p) => (p.bt ?? 0) > 1));
  const hasGForceData =
    !hasPoints ||
    pointsHaveSignal(primaryPoints, (p) => Math.abs(p.gx) > 0.05 || Math.abs(p.gy) > 0.05);
  const hasOvertakeActivity =
    capabilities.has_overtake &&
    (!hasPoints || pointsHaveSignal(primaryPoints, (p) => p.ot > 0));

  let observedMaxGear = 0;
  if (primaryPoints) {
    for (let i = 0; i < primaryPoints.length; i++) {
      if (primaryPoints[i].g > observedMaxGear && primaryPoints[i].g < 12) {
        observedMaxGear = primaryPoints[i].g;
      }
    }
  }
  const maxGear = Math.max(5, capabilities.max_gear || 6, observedMaxGear);

  // Aero mode: Active Aero X-Mode ONLY for sims supporting it (EA F1 2026+)
  const regNum = Number.parseInt(regYear, 10);
  const aeroMode: AeroDisplayMode = !capabilities.has_aero_drs
    ? "none"
    : profile.supportsActiveAero && Number.isFinite(regNum) && regNum >= 2026
      ? "active_aero"
      : "drs";

  const showErs = capabilities.has_ers;
  const showAero = aeroMode !== "none";
  const aeroLabel =
    aeroMode === "active_aero" ? "Active Aero (X-Mode)" : aeroMode === "drs" ? "DRS" : "";
  const aeroShortLabel = aeroMode === "active_aero" ? "X-Mode" : aeroMode === "drs" ? "DRS" : "";
  const showOvertake = hasOvertakeActivity;
  const showAbsTc = !showErs && !showAero && capabilities.has_abs_tc_channels;
  const showElevation =
    !showErs &&
    !showAero &&
    !showAbsTc &&
    (session.discipline === "rally" || session.session_format === "stage") &&
    capabilities.has_elevation;

  const hasPrimaryOverlay = showErs || showAero || showAbsTc || showElevation;
  const showSteeringFallback = !hasPrimaryOverlay && (hasSteerData || !hasRpmData);
  const showRpmFallback = !hasPrimaryOverlay && hasRpmData;

  const titleParts: string[] = [];
  const legendItems: Panel4LegendItem[] = [
    { label: `Gear (1-${maxGear})`, colorClass: "text-sky-400" },
  ];

  if (showErs) {
    titleParts.push("ERS Battery");
    legendItems.push({ label: "ERS %", colorClass: "text-violet-400" });
  }
  if (showAero) {
    titleParts.push(aeroLabel);
    legendItems.push({ label: aeroShortLabel, colorClass: "text-amber-300" });
  }
  if (showOvertake) {
    legendItems.push({ label: "Overtake", colorClass: "text-cyan-300" });
  }
  if (showAbsTc) {
    titleParts.push("Electronics (ABS / TC)");
    legendItems.push({ label: "ABS Active", colorClass: "text-rose-400" });
    legendItems.push({ label: "TC Active", colorClass: "text-amber-400" });
  }
  if (showElevation) {
    titleParts.push("Stage Elevation");
    legendItems.push({ label: "Elevation", colorClass: "text-emerald-300" });
  }
  if (showSteeringFallback) {
    titleParts.push("Steering");
    legendItems.push({ label: "Steering", colorClass: "text-violet-400" });
  }
  if (showRpmFallback) {
    titleParts.push("RPM");
    legendItems.push({ label: "RPM", colorClass: "text-amber-400" });
  }

  let panel4Title = `Gear (1-${maxGear})`;
  if (titleParts.length === 1) {
    panel4Title = `Gear (1-${maxGear}) & ${titleParts[0]}`;
  } else if (titleParts.length === 2) {
    panel4Title = `Gear (1-${maxGear}), ${titleParts[0]} & ${titleParts[1]}`;
  } else if (titleParts.length > 2) {
    const last = titleParts[titleParts.length - 1];
    panel4Title = `Gear (1-${maxGear}), ${titleParts.slice(0, -1).join(", ")} & ${last}`;
  }

  // Deduplicated toggleable extra channels
  const extraChannelOptions: ExtraChannelOption[] = [];
  if (!showSteeringFallback && hasSteerData) {
    extraChannelOptions.push({ id: "steer", label: "Steering", color: "#38bdf8" });
  }
  if (!showRpmFallback && hasRpmData) {
    extraChannelOptions.push({ id: "rpm", label: "RPM", color: "#f59e0b" });
  }
  if (hasGForceData) {
    extraChannelOptions.push({ id: "gforce", label: "G-Forces", color: "#f97316" });
  }
  if (hasTpData) {
    extraChannelOptions.push({ id: "psi", label: "Tyre PSI", color: "#34d399" });
  }
  if (hasBtData) {
    extraChannelOptions.push({ id: "brktemp", label: "Brake Temp (°F)", color: "#fb7185" });
  }
  if (capabilities.has_yaw) {
    extraChannelOptions.push({ id: "yaw", label: "Slip Angle (°)", color: "#c084fc" });
  }
  if (capabilities.extra_channels) {
    for (const ec of capabilities.extra_channels) {
      extraChannelOptions.push({
        id: `ext:${ec.key}`,
        label: ec.unit ? `${ec.label} (${ec.unit})` : ec.label,
        color: "#facc15",
      });
    }
  }

  const trackMapReadout: TrackMapReadoutMode = capabilities.has_ers
    ? "ers"
    : capabilities.has_abs_tc_channels
      ? "abs_tc"
      : capabilities.has_elevation
        ? "elevation"
        : hasRpmData
          ? "rpm"
          : "throttle";

  return {
    effectiveSim,
    simShort,
    capabilities,
    unitLabel,
    hasRegulationYear,
    regYearBadgeText,
    sessionHeaderTag,
    chatContextTag,
    editForm: {
      sessionTypes,
      showRegulationYear: hasRegulationYear,
      regulationLabel: profile.regulationLabel,
      regulationOptions,
      showSessionFormat:
        profile.allowedFormats.length > 1 || session.session_format === "stage",
      allowedFormats,
      allowedSurfaces,
      showCarClass: profile.showCarClass || Boolean(session.car_class),
    },
    charts: {
      maxGear,
      showClutch: hasClutchActivity,
      showHandbrake: capabilities.has_handbrake,
      hasRpmData,
      hasSteerData,
      hasTpData,
      hasBtData,
      hasGForceData,
      aeroMode,
      panel4: {
        title: panel4Title,
        legendItems,
        maxGear,
        showErs,
        showAero,
        aeroLabel,
        aeroShortLabel,
        showOvertake,
        showAbsTc,
        showElevation,
        showSteeringFallback,
        showRpmFallback,
      },
      extraChannelOptions,
    },
    trackMapReadout,
    quickPrompts: buildQuickPrompts(session, capabilities, aeroLabel, unitLabel),
  };
}

export function getVisibleStatCardIds(
  session: Pick<SimUiSessionInput, "discipline">,
  lap: LapSummary,
  caps: SessionCapabilities
): StatCardId[] {
  const dm = lap.discipline_metrics;
  const ids: StatCardId[] = ["top_speed"];

  if (caps.has_tyre_temps && lap.avg_tyre_temp_c > 0) ids.push("tyre_temp");
  if (caps.has_tyre_pressures && dm?.avg_tyre_psi) ids.push("hot_psi");
  if (caps.has_tyre_wear) ids.push("tyre_wear");
  if (caps.has_abs_tc_channels && dm !== undefined) ids.push("abs_tc");
  if (caps.has_brake_temps && dm?.max_brake_temp_c) ids.push("max_brake_temp");
  if (caps.has_ers) ids.push("ers_end");
  if (caps.has_fuel && (lap.fuel_start_kg > 0 || lap.fuel_end_kg > 0)) ids.push("fuel");
  if (caps.has_handbrake) ids.push("handbrake");
  if (session.discipline === "rally" && (dm?.jump_count ?? 0) > 0) ids.push("jumps");
  if (caps.has_elevation && (dm?.elevation_gain_m || dm?.elevation_loss_m)) ids.push("elevation");
  if (caps.has_yaw && (dm?.max_slip_angle_deg ?? 0) > 0) ids.push("slip_angle");
  if (caps.has_slip && !caps.has_abs_tc_channels && session.discipline !== "rally") {
    ids.push("lockups_spin");
  }
  ids.push("pedal_overlap", "coast_time");

  return ids;
}

const STAT_GRID_CLASSES: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
  5: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5",
  6: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6",
  7: "grid-cols-2 sm:grid-cols-4 lg:grid-cols-7",
};

export function getStatGridClass(count: number): string {
  return STAT_GRID_CLASSES[count] ?? "grid-cols-2 sm:grid-cols-4 lg:grid-cols-4";
}
