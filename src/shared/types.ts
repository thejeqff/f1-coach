export type F1RegulationYear = "2024" | "2025" | "2026" | string;
export type RegulationYear = string;
export type TraceResolution = "adaptive_650" | "60hz";
export type RacingDiscipline =
  | "formula"
  | "gt"
  | "prototype"
  | "touring"
  | "rally"
  | "road"
  | "other";
export type SessionFormat = "circuit" | "stage";
export type SurfaceType = "tarmac" | "wet_tarmac" | "gravel" | "snow" | "mixed";

export interface ExtraChannelMeta {
  key: string;
  label: string;
  unit?: string;
  min: number;
  max: number;
}

export interface SessionCapabilities {
  has_ers: boolean;
  has_aero_drs: boolean;
  has_overtake: boolean;
  has_abs_tc_channels: boolean;
  has_clutch: boolean;
  has_handbrake: boolean;
  has_tyre_temps: boolean;
  has_tyre_pressures: boolean;
  has_tyre_wear: boolean;
  has_brake_temps: boolean;
  has_suspension: boolean;
  has_slip: boolean;
  has_terrain: boolean;
  has_fuel: boolean;
  fuel_unit?: "kg" | "L";
  has_gps: boolean;
  gps_reconstructed?: boolean;
  has_elevation: boolean;
  has_yaw: boolean;
  max_gear: number;
  extra_channels?: ExtraChannelMeta[];
}

export function inferSessionCapabilities(sess: {
  sim?: string;
  discipline?: string;
  regulation_year?: string;
  filename?: string;
  game_display_name?: string;
  capabilities?: Partial<SessionCapabilities> | null;
}): SessionCapabilities {
  const sim = (sess.sim || "ea_f1").toLowerCase();
  const fn = (sess.filename || "").toLowerCase();
  const gdn = (sess.game_display_name || "").toLowerCase();
  const existing = sess.capabilities;
  if (existing && typeof existing === "object" && Object.keys(existing).length > 0) {
    return {
      has_ers: Boolean(existing.has_ers),
      has_aero_drs: Boolean(existing.has_aero_drs),
      has_overtake: Boolean(existing.has_overtake),
      has_abs_tc_channels: Boolean(existing.has_abs_tc_channels),
      has_clutch: Boolean(existing.has_clutch),
      has_handbrake: Boolean(existing.has_handbrake),
      has_tyre_temps: Boolean(existing.has_tyre_temps),
      has_tyre_pressures: Boolean(existing.has_tyre_pressures),
      has_tyre_wear: Boolean(existing.has_tyre_wear),
      has_brake_temps: Boolean(existing.has_brake_temps),
      has_suspension: Boolean(existing.has_suspension),
      has_slip: Boolean(existing.has_slip),
      has_terrain: Boolean(existing.has_terrain),
      has_fuel: Boolean(existing.has_fuel),
      fuel_unit: existing.fuel_unit ?? (sim === "ea_f1" ? "kg" : "L"),
      has_gps: Boolean(existing.has_gps),
      gps_reconstructed: Boolean(existing.gps_reconstructed),
      has_elevation: Boolean(existing.has_elevation),
      has_yaw: Boolean(existing.has_yaw),
      max_gear:
        Number.isFinite(existing.max_gear) && (existing.max_gear ?? 0) > 0
          ? Number(existing.max_gear)
          : sim === "ea_f1"
            ? 8
            : 6,
      ...(Array.isArray(existing.extra_channels) && existing.extra_channels.length > 0
        ? { extra_channels: existing.extra_channels }
        : {}),
    };
  }

  const disc = (sess.discipline || (sim === "ea_f1" ? "formula" : "other")).toLowerCase();
  const regNum = Number.parseInt(String(sess.regulation_year || "2026"), 10);
  const isDefaultOrLegacySim =
    sim === "" || sim === "ea_f1" || sim === "generic" || sim === "srt_other";
  const looksAcc =
    sim === "acc" ||
    (isDefaultOrLegacySim &&
      (/^acc[-_]/i.test(fn) ||
        gdn.includes("assetto corsa competizione") ||
        /\bacc\b/.test(gdn)));
  const looksMotec = fn.endsWith(".ld");
  const explicitNonFormula = Boolean(sess.discipline) && sess.discipline !== "formula";

  if (looksAcc || disc === "gt") {
    return {
      has_ers: false,
      has_aero_drs: false,
      has_overtake: false,
      has_abs_tc_channels: true,
      has_clutch: false,
      has_handbrake: false,
      has_tyre_temps: true,
      has_tyre_pressures: true,
      has_tyre_wear: false,
      has_brake_temps: true,
      has_suspension: true,
      has_slip: true,
      has_terrain: false,
      has_fuel: true,
      fuel_unit: "L",
      has_gps: true,
      has_elevation: false,
      has_yaw: true,
      max_gear: 6,
    };
  }

  if (sim === "ea_wrc" || sim === "rbr" || disc === "rally") {
    return {
      has_ers: false,
      has_aero_drs: false,
      has_overtake: false,
      has_abs_tc_channels: false,
      has_clutch: true,
      has_handbrake: true,
      has_tyre_temps: false,
      has_tyre_pressures: false,
      has_tyre_wear: false,
      has_brake_temps: true,
      has_suspension: true,
      has_slip: true,
      has_terrain: false,
      has_fuel: false,
      has_gps: true,
      has_elevation: true,
      has_yaw: true,
      max_gear: 6,
    };
  }

  if (
    (sim === "ea_f1" || (disc === "formula" && sim === "")) &&
    !explicitNonFormula &&
    !looksAcc &&
    !looksMotec
  ) {
    return {
      has_ers: true,
      has_aero_drs: true,
      has_overtake: Number.isFinite(regNum) && regNum >= 2026,
      has_abs_tc_channels: false,
      has_clutch: false,
      has_handbrake: false,
      has_tyre_temps: true,
      has_tyre_pressures: false,
      has_tyre_wear: true,
      has_brake_temps: false,
      has_suspension: false,
      has_slip: true,
      has_terrain: true,
      has_fuel: true,
      fuel_unit: "kg",
      has_gps: true,
      has_elevation: false,
      has_yaw: false,
      max_gear: 8,
    };
  }

  return {
    has_ers: false,
    has_aero_drs: false,
    has_overtake: false,
    has_abs_tc_channels: false,
    has_clutch: false,
    has_handbrake: false,
    has_tyre_temps: false,
    has_tyre_pressures: false,
    has_tyre_wear: false,
    has_brake_temps: false,
    has_suspension: false,
    has_slip: false,
    has_terrain: false,
    has_fuel: false,
    has_gps: false,
    has_elevation: false,
    has_yaw: false,
    max_gear: 6,
  };
}

export interface LapDisciplineMetrics {
  // GT / Touring / Electronics
  abs_active_ms?: number;
  abs_active_pct?: number;
  tc_active_ms?: number;
  tc_active_pct?: number;
  avg_tyre_psi?: [number, number, number, number]; // FL, FR, RL, RR
  avg_brake_temp_c?: number;
  max_brake_temp_c?: number;
  bumpstop_hits?: number;
  // Rally / Stage / Slip
  handbrake_ms?: number;
  handbrake_events?: number;
  clutch_events?: number;
  jump_count?: number;
  airtime_ms?: number;
  elevation_gain_m?: number;
  elevation_loss_m?: number;
  avg_slip_angle_deg?: number;
  max_slip_angle_deg?: number;
  avg_speed_kph?: number;
  stage_distance_m?: number;
}

export interface TelemetryEvent {
  lap: number;
  distance_m: number;
  lap_time_s: number;
  category:
    | "TYRE"
    | "PIT"
    | "WEATHER"
    | "SAFETY_CAR"
    | "FLAG"
    | "POSITION"
    | "ERS"
    | "SETUP"
    | "PENALTY"
    | "DAMAGE"
    | "REPAIR"
    | "OFF_TRACK";
  message: string;
}

export interface LapInputMetrics {
  pedal_overlap_ms: number; // active two-foot overlap (thr >= 5% && brk >= 5%, excl. ECU downshift blips)
  pedal_overlap_m: number;
  pedal_overlap_events: number; // distinct episodes >= 50ms
  peak_overlap_pct: number; // max min(thr, brk), 0.1% precision
  brake_drag_ms: number; // resting-foot brake drag (thr >= 80% && 0.5% <= brk < 5%)
  brake_drag_max_pct: number;
  coast_ms: number; // neither pedal pressed (thr < 5% && brk < 5% while spd > 30 kph)
  coast_m: number;
  aero_open_pct: number; // % of lap distance with Active Aero X-Mode or DRS active
  overtake_used_ms: number; // duration of 2026+ Overtake mode deployment
  downshift_blips?: number; // ECU/rev-match downshift throttle blips excluded from pedal overlap
}

export interface CornerMetric {
  corner_index: number;
  name: string;
  start_dist_m: number;
  apex_dist_m: number;
  exit_dist_m: number;
  entry_speed_kph: number;
  min_speed_kph: number;
  exit_speed_kph: number;
  brake_start_m: number | null;
  max_brake_pct: number;
  min_gear: number;
  throttle_on_m: number | null;
  // Extended full-rate diagnostic fields (optional for legacy JSON compatibility)
  trail_brake_end_m?: number | null;
  trail_brake_dist_m?: number | null;
  entry_overlap_ms?: number;
  exit_overlap_ms?: number;
  peak_overlap_pct?: number;
  coast_ms?: number;
  coast_m?: number;
  steering_at_heavy_brake?: number;
  lockup_wheels?: Array<"FL" | "FR">;
  wheelspin_wheels?: Array<"RL" | "RR">;
  kerb_used?: boolean;
  off_track?: boolean;
  // Cross-discipline corner diagnostic fields
  abs_triggered?: boolean;
  tc_triggered?: boolean;
  handbrake_used?: boolean;
  max_slip_angle_deg?: number;
  elevation_delta_m?: number;
}

export interface LapSummary {
  id?: string;
  session_id?: string;
  lap_number: number;
  lap_time_s: number;
  is_valid: boolean;
  is_partial: boolean;
  is_best: boolean;
  coverage_pct: number;
  compound: string;
  tyre_age: number;
  fuel_start_kg: number;
  fuel_end_kg: number;
  wear_fl_pct: number;
  wear_fr_pct: number;
  wear_rl_pct: number;
  wear_rr_pct: number;
  max_speed_kph: number;
  avg_tyre_temp_c: number;
  max_tyre_temp_c: number;
  ers_end_pct: number;
  pos_end: number;
  lockup_events: number;
  wheelspin_events: number;
  corner_metrics: CornerMetric[];
  input_metrics?: LapInputMetrics;
  discipline_metrics?: LapDisciplineMetrics;
}

/** Compact trace sample stored in R2 for interactive charts + legacy fallback */
export interface TracePoint {
  d: number; // lap_distance (m)
  t: number; // lap_time (s)
  spd: number; // speed (km/h)
  thr: number; // throttle (0..100)
  brk: number; // brake (0..100)
  str: number; // steering (-1..1)
  g: number; // gear
  rpm: number; // rpm
  ers: number; // ers store %
  aero: number; // activeAero_mode (2026+) or drs (2024/2025)
  ot: number; // overtake mode (2026+)
  gx: number; // longitudinal g-force (+ accel, - braking)
  gy: number; // lateral g-force
  x: number; // world_position_X (or reconstructed X)
  y: number; // world_position_Y (or reconstructed Y)
  hi: number; // 1 = high-interest corner/braking/shift/slip point, 0 = steady straight
  // Optional cross-discipline sparse fields
  clt?: number; // clutch press (0..100)
  hb?: number; // handbrake (0..100)
  abs?: number; // ABS intervention (0..1 or 0..100)
  tc?: number; // TC intervention (0..1 or 0..100)
  z?: number; // elevation (m)
  yaw?: number; // vehicle slip angle (deg)
  gz?: number; // vertical g-force
  tp?: number; // avg hot tyre pressure (PSI)
  bt?: number; // avg or max brake temp (°C)
  extra?: Record<string, number>; // auto-discovered unseen channels
}

export interface LapTraceBundle {
  lap_number: number;
  points: TracePoint[];
}

/** Columnar un-downsampled full-rate lap/stage trace stored gzipped per-lap in R2 */
export interface FullLapTrace60Hz {
  version: 1 | 2;
  lap_number: number;
  sample_count: number;
  sample_rate_hz?: number;
  d: number[];
  t: number[];
  spd: number[];
  thr: number[]; // 0..100 with 0.1% precision
  brk: number[]; // 0..100 with 0.1% precision
  str: number[]; // -1..1
  g: number[];
  rpm: number[];
  ers: number[]; // 0..100%
  ers_mode: number[]; // 0=None, 1=Medium, 2=Hotlap, 3=Overtake
  aero: number[];
  ot: number[];
  gx: number[];
  gy: number[];
  x: number[];
  y: number[];
  slip: [number[], number[], number[], number[]]; // FL, FR, RL, RR
  tyre_t: [number[], number[], number[], number[]]; // FL, FR, RL, RR (°C)
  terrain: [number[], number[], number[], number[]]; // FL, FR, RL, RR
  // Optional v2 cross-discipline arrays
  clt?: number[]; // clutch press 0..100
  hb?: number[]; // handbrake 0..100
  abs?: number[]; // ABS activity 0..1
  tc?: number[]; // TC activity 0..1
  z?: number[]; // elevation (m)
  yaw?: number[]; // slip angle (deg)
  gz?: number[]; // vertical g-force
  tyre_p?: [number[], number[], number[], number[]]; // FL, FR, RL, RR (PSI)
  brake_t?: [number[], number[], number[], number[]]; // FL, FR, RL, RR (°C)
  susp?: [number[], number[], number[], number[]]; // FL, FR, RL, RR (mm)
  extra_channels?: Record<string, number[]>; // auto-discovered dynamic channels
}

export interface KnownTelemetryFile {
  id: string;
  filename: string;
  sim?: string;
  game_display_name?: string;
  trace_resolution: TraceResolution;
  source_file_size: number;
  total_lap_count: number;
  track_length_m?: number;
  companion_count?: number;
  has_capabilities?: boolean;
  has_session_rules?: boolean;
  needs_reparse?: boolean;
}

export interface ParsedSessionPayload {
  sim: string;
  game_display_name: string;
  filename: string;
  car_id: string;
  track_raw: string;
  track_city: string;
  track_length_m: number;
  regulation_year: RegulationYear;
  discipline?: RacingDiscipline;
  car_class?: string;
  session_format?: SessionFormat;
  surface_type?: SurfaceType;
  sample_rate_hz?: number;
  capabilities?: SessionCapabilities;
  session_type: string;
  session_confidence: "high" | "medium" | "low";
  session_reason: string;
  game_mode_label: string;
  recorded_at: string;
  weather: string;
  track_temp_c: number;
  air_temp_c: number;
  best_lap_s: number | null;
  valid_lap_count: number;
  total_lap_count: number;
  constant_groups: Record<string, Record<string, string>>;
  assists: Record<string, string>;
  setup: Record<string, string>;
  events: TelemetryEvent[];
  preamble_text: string;
  laps: LapSummary[];
  traces: LapTraceBundle[];
  trace_resolution?: TraceResolution;
  source_file_size?: number;
  force_reparse?: boolean;
}

export interface SessionListItem {
  id: string;
  sim: string;
  game_display_name: string;
  filename: string;
  car_id: string;
  track_raw: string;
  track_city: string;
  track_length_m: number;
  regulation_year: RegulationYear;
  discipline?: RacingDiscipline;
  car_class?: string;
  session_format?: SessionFormat;
  surface_type?: SurfaceType;
  sample_rate_hz?: number;
  capabilities?: SessionCapabilities;
  session_type: string;
  game_mode_label: string;
  recorded_at: string;
  weather: string;
  track_temp_c: number;
  air_temp_c: number;
  best_lap_s: number | null;
  valid_lap_count: number;
  total_lap_count: number;
  user_notes?: string;
  trace_resolution?: TraceResolution;
  source_file_size?: number;
  created_at: string;
}

export interface SessionPatch {
  sim?: string;
  game_display_name?: string;
  session_type?: string;
  track_city?: string;
  car_id?: string;
  regulation_year?: RegulationYear;
  discipline?: RacingDiscipline;
  car_class?: string;
  session_format?: SessionFormat;
  surface_type?: SurfaceType;
  user_notes?: string;
}

export interface SessionDetail extends SessionListItem {
  session_confidence: string;
  session_reason: string;
  constant_groups: Record<string, Record<string, string>>;
  assists: Record<string, string>;
  setup: Record<string, string>;
  events: TelemetryEvent[];
  preamble_text: string;
  laps: LapSummary[];
  traces: LapTraceBundle[];
}

export interface TrackPbEntry {
  lap_time_s: number;
  car_id: string;
  regulation_year: string;
  session_id: string;
  date: string;
  sim?: string;
  discipline?: RacingDiscipline;
  car_class?: string;
}

export interface DriverProfile {
  id: number;
  display_name: string;
  rig_notes: string;
  goals: string;
  coaching_tone: string;
  preferred_units: "kph" | "mph";
  latest_assists: Record<string, string>;
  assists_by_sim?: Record<string, Record<string, string>>;
  track_pbs: Record<string, TrackPbEntry>;
  updated_at: string;
}

export interface SkillMilestone {
  id: string;
  category: string;
  title: string;
  description: string;
  target_assist_or_metric: string;
  sort_order: number;
  status: "locked" | "active" | "mastered";
  coach_notes: string;
  discipline?: "universal" | "formula" | "gt" | "rally";
  updated_at: string;
}

export interface GroundingSource {
  type: "web" | "knowledge" | "telemetry" | "reference";
  title: string;
  url?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  attached_session_id: string | null;
  attached_lap_numbers: number[];
  grounding_sources: GroundingSource[];
  created_at: string;
}

export const KNOWLEDGE_CATEGORIES = [
  "Notebook Import",
  "Calendar & Career",
  "Sim Reference / Rules",
  "Track / Stage Guide",
  "Car Setup",
  "Driving Technique",
] as const;

export interface KnowledgeSourceUrl {
  title: string;
  url: string;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  category: string;
  source_filename: string;
  content_preview: string;
  chunk_count: number;
  created_at: string;
  source_type?: "user" | "coach";
  source_urls?: KnowledgeSourceUrl[];
  updated_at?: string;
}

export interface KnowledgeDocDetail extends KnowledgeDoc {
  content: string;
}

export interface WebSearchActionPayload {
  queries: string[];
  reason: string;
  urls?: string[];
  focus_domains?: string[];
}

export interface SaveKnowledgeActionPayload {
  mode: "create" | "update";
  doc_id?: string;
  title: string;
  category: string;
  content: string;
  reason: string;
  change_summary?: string;
  source_urls?: KnowledgeSourceUrl[];
  existing_doc?: {
    id: string;
    title: string;
    category: string;
    content: string;
    updated_at: string;
  };
}

export type PendingCoachAction =
  | {
      id: string;
      user_message_id: string;
      action_type: "web_search";
      payload: WebSearchActionPayload;
      created_at: string;
    }
  | {
      id: string;
      user_message_id: string;
      action_type: "save_knowledge";
      payload: SaveKnowledgeActionPayload;
      created_at: string;
    };

export interface ChatCursor {
  created_at: string;
  id: string;
}

export interface ChatPageResponse {
  messages: ChatMessage[];
  has_more: boolean;
  oldest_cursor: ChatCursor | null;
  memory_summary_count: number;
  pending_action: PendingCoachAction | null;
  sync_token: string;
  server_time: string;
}

export type ChatSyncResponse =
  | {
      unchanged: true;
      sync_token: string;
      server_time: string;
    }
  | ({ unchanged?: false } & ChatPageResponse);

export interface ChatSendResponse {
  user_message?: ChatMessage;
  message: ChatMessage | null;
  pending_action?: PendingCoachAction | null;
  knowledge_changed?: boolean;
  sync_token?: string;
}

