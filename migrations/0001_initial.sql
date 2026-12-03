-- F1 Coach & Telemetry Studio — Initial D1 Schema

CREATE TABLE IF NOT EXISTS driver_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  display_name TEXT NOT NULL DEFAULT 'Driver',
  rig_notes TEXT NOT NULL DEFAULT 'Sim rig (update with your wheel/pedals or controller)',
  goals TEXT NOT NULL DEFAULT 'Doing this as a fun hobby exercise — steadily building real sim racing technique and confidence without pressure.',
  coaching_tone TEXT NOT NULL DEFAULT 'Friendly, encouraging race engineer and mentor',
  preferred_units TEXT NOT NULL DEFAULT 'mph',
  latest_assists_json TEXT NOT NULL DEFAULT '{}',
  track_pbs_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO driver_profile (id) VALUES (1);

CREATE TABLE IF NOT EXISTS skill_milestones (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  target_assist_or_metric TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'locked' CHECK (status IN ('locked', 'active', 'mastered')),
  coach_notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO skill_milestones (id, category, title, description, target_assist_or_metric, sort_order, status) VALUES
  ('consistency-markers', 'Fundamentals', 'Braking Markers & Lap Consistency', 'Hit repeatable braking references and keep valid lap times within ~0.5s across a stint.', 'Valid lap rate > 80%', 1, 'active'),
  ('racing-line-off', 'Vision & Track Craft', 'Driving Without the Racing Line', 'Learn tracks using 150m/100m/50m boards, kerbs, and rubbered-in tarmac so your eyes look further ahead.', 'racingLineAssist = Off', 2, 'active'),
  ('manual-gears', 'Car Control', 'Manual Shifting & Engine Braking', 'Take control of upshifts and downshifts to rotate the car on entry and avoid wheelspin on exit.', 'gearAssist = Manual', 3, 'locked'),
  ('trail-braking', 'Braking Technique', 'Trail Braking Fundamentals', 'Bleed brake pressure smoothly as you turn in so front tyres stay loaded into the apex without locking up.', 'Smooth brake release curve', 4, 'locked'),
  ('traction-control-off', 'Throttle Control', 'Progressive Throttle (TC Off)', 'Feed throttle linearly out of slow corners to minimize rear wheel slip and unlock exit speed.', 'tractionCtrlAssist = Off', 5, 'locked'),
  ('abs-off', 'Braking Technique', 'Threshold Braking (ABS Off)', 'Peak at 90-100% brake pressure at high speed, then modulate down as aero downforce drops.', 'absAssist = Off', 6, 'locked'),
  ('ers-aero-mgmt', 'Race Systems', 'Manual ERS & 2026 Active Aero / Overtake', 'Deploy battery strategically on key straights and manage 2026 harvest limits / overtake windows.', 'ersAssist = Off', 7, 'locked'),
  ('tyre-management', 'Racecraft', 'Tyre Temps, Wear & Stint Pacing', 'Keep carcass temps in the optimal window and balance front/rear wear across longer stints.', 'Balanced FL/FR/RL/RR wear', 8, 'locked'),
  ('setup-tuning', 'Engineering', 'Targeted Car Setup Tweaking', 'Adjust brake bias, on-throttle diff, wings, and ride height based on telemetry symptoms.', 'Purposeful setup changes', 9, 'locked'),
  ('wet-weather', 'All-Weather Mastery', 'Wet & Mixed-Condition Control', 'Find off-line grip, manage inter/wet crossover points, and modulate inputs in low grip.', 'Clean wet stint telemetry', 10, 'locked');

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  sim TEXT NOT NULL DEFAULT 'ea_f1',
  game_display_name TEXT NOT NULL DEFAULT 'EA Sports F1 25',
  filename TEXT NOT NULL,
  car_id TEXT NOT NULL,
  track_raw TEXT NOT NULL,
  track_city TEXT NOT NULL,
  track_length_m INTEGER NOT NULL DEFAULT 0,
  regulation_year TEXT NOT NULL DEFAULT '2026',
  session_type TEXT NOT NULL DEFAULT 'GP',
  session_confidence TEXT NOT NULL DEFAULT 'medium',
  session_reason TEXT NOT NULL DEFAULT '',
  game_mode_label TEXT NOT NULL DEFAULT '',
  recorded_at TEXT NOT NULL,
  weather TEXT NOT NULL DEFAULT 'Clear',
  track_temp_c REAL NOT NULL DEFAULT 0,
  air_temp_c REAL NOT NULL DEFAULT 0,
  best_lap_s REAL,
  valid_lap_count INTEGER NOT NULL DEFAULT 0,
  total_lap_count INTEGER NOT NULL DEFAULT 0,
  constant_groups_json TEXT NOT NULL DEFAULT '{}',
  assists_json TEXT NOT NULL DEFAULT '{}',
  setup_json TEXT NOT NULL DEFAULT '{}',
  events_json TEXT NOT NULL DEFAULT '[]',
  preamble_text TEXT NOT NULL DEFAULT '',
  r2_trace_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_track ON sessions(track_city);
CREATE INDEX IF NOT EXISTS idx_sessions_created ON sessions(created_at DESC);

CREATE TABLE IF NOT EXISTS laps (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  lap_number INTEGER NOT NULL,
  lap_time_s REAL NOT NULL,
  is_valid INTEGER NOT NULL DEFAULT 1,
  is_partial INTEGER NOT NULL DEFAULT 0,
  is_best INTEGER NOT NULL DEFAULT 0,
  coverage_pct REAL NOT NULL DEFAULT 100,
  compound TEXT NOT NULL DEFAULT 'Unknown',
  tyre_age INTEGER NOT NULL DEFAULT 0,
  fuel_start_kg REAL NOT NULL DEFAULT 0,
  fuel_end_kg REAL NOT NULL DEFAULT 0,
  wear_fl_pct REAL NOT NULL DEFAULT 0,
  wear_fr_pct REAL NOT NULL DEFAULT 0,
  wear_rl_pct REAL NOT NULL DEFAULT 0,
  wear_rr_pct REAL NOT NULL DEFAULT 0,
  max_speed_kph REAL NOT NULL DEFAULT 0,
  avg_tyre_temp_c REAL NOT NULL DEFAULT 0,
  max_tyre_temp_c REAL NOT NULL DEFAULT 0,
  ers_end_pct REAL NOT NULL DEFAULT 0,
  pos_end INTEGER NOT NULL DEFAULT 0,
  lockup_events INTEGER NOT NULL DEFAULT 0,
  wheelspin_events INTEGER NOT NULL DEFAULT 0,
  corner_metrics_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_laps_session ON laps(session_id, lap_number);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  attached_session_id TEXT,
  attached_lap_numbers_json TEXT NOT NULL DEFAULT '[]',
  grounding_sources_json TEXT NOT NULL DEFAULT '[]',
  is_summarized INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_chat_created ON chat_messages(created_at ASC);

CREATE TABLE IF NOT EXISTS memory_summaries (
  id TEXT PRIMARY KEY,
  summary_text TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  start_created_at TEXT NOT NULL,
  end_created_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS knowledge_docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Notebook Import',
  source_filename TEXT NOT NULL DEFAULT '',
  content_preview TEXT NOT NULL DEFAULT '',
  chunk_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES knowledge_docs(id) ON DELETE CASCADE,
  doc_title TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chunks_doc ON knowledge_chunks(doc_id);
