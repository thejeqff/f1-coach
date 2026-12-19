export type RegulationYear = "2024" | "2025" | "2026";
export type TraceResolution = "adaptive_650" | "60hz";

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
  pedal_overlap_ms: number; // active two-foot overlap (thr >= 5% && brk >= 5%)
  pedal_overlap_m: number;
  pedal_overlap_events: number; // distinct episodes >= 50ms
  peak_overlap_pct: number; // max min(thr, brk), 0.1% precision
  brake_drag_ms: number; // resting-foot brake drag (thr >= 80% && 0.5% <= brk < 5%)
  brake_drag_max_pct: number;
  coast_ms: number; // neither pedal pressed (thr < 5% && brk < 5% while spd > 30 kph)
  coast_m: number;
  aero_open_pct: number; // % of lap distance with Active Aero X-Mode or DRS active
  overtake_used_ms: number; // duration of 2026 Overtake mode deployment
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
  // Extended 60 Hz diagnostic fields (optional for legacy JSON compatibility)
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
  aero: number; // activeAero_mode (2026) or drs (2024/2025)
  ot: number; // overtake mode (2026)
  gx: number; // longitudinal g-force
  gy: number; // lateral g-force
  x: number; // world_position_X
  y: number; // world_position_Y
  hi: number; // 1 = high-interest corner/braking/shift/slip point, 0 = steady straight
}

export interface LapTraceBundle {
  lap_number: number;
  points: TracePoint[];
}

/** Columnar un-downsampled 60 Hz lap trace stored gzipped per-lap in R2 */
export interface FullLapTrace60Hz {
  version: 1;
  lap_number: number;
  sample_count: number;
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
}

export interface KnownTelemetryFile {
  id: string;
  filename: string;
  trace_resolution: TraceResolution;
  source_file_size: number;
  total_lap_count: number;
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
  session_type?: string;
  track_city?: string;
  car_id?: string;
  regulation_year?: RegulationYear;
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

export interface DriverProfile {
  id: number;
  display_name: string;
  rig_notes: string;
  goals: string;
  coaching_tone: string;
  preferred_units: "kph" | "mph";
  latest_assists: Record<string, string>;
  track_pbs: Record<string, { lap_time_s: number; car_id: string; regulation_year: string; session_id: string; date: string }>;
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

export interface KnowledgeDoc {
  id: string;
  title: string;
  category: string;
  source_filename: string;
  content_preview: string;
  chunk_count: number;
  created_at: string;
}
