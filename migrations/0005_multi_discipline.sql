-- Multi-discipline telemetry support, capability manifests, per-sim assists, and GT/Rally skill tracks
ALTER TABLE sessions ADD COLUMN discipline TEXT NOT NULL DEFAULT 'formula';
ALTER TABLE sessions ADD COLUMN car_class TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN session_format TEXT NOT NULL DEFAULT 'circuit';
ALTER TABLE sessions ADD COLUMN surface_type TEXT NOT NULL DEFAULT 'tarmac';
ALTER TABLE sessions ADD COLUMN sample_rate_hz REAL NOT NULL DEFAULT 60;
ALTER TABLE sessions ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE laps ADD COLUMN discipline_metrics_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE driver_profile ADD COLUMN assists_by_sim_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE skill_milestones ADD COLUMN discipline TEXT NOT NULL DEFAULT 'formula';

-- Reclassify universal core milestones while keeping F1-specific ones in 'formula'
UPDATE skill_milestones
SET discipline = 'universal'
WHERE id IN (
  'consistency-markers',
  'racing-line-off',
  'manual-gears',
  'trail-braking',
  'tyre-management',
  'setup-tuning',
  'wet-weather'
);

-- Seed GT / Sportscar and Rally skill tracks
INSERT OR IGNORE INTO skill_milestones (id, category, title, description, target_assist_or_metric, sort_order, status, discipline) VALUES
  ('gt-tyre-pressure-window', 'Tyre & Thermal', 'GT Tyre Pressure & Brake Window', 'Dial hot slick pressures into the ~26.0–27.0 PSI window (ACC) and keep brake discs in optimal operating temperature.', 'Hot PSI 26.0–27.0 / balanced brake temps', 11, 'active', 'gt'),
  ('gt-abs-tc-calibration', 'Race Systems', 'Factory ABS & TC Modulation', 'Treat GT3/GT4 ABS and TC as live racing tools—reduce unnecessary ABS buzz on entry and tune TC for tyre life & rain.', 'Minimize peak ABS/TC intervention %', 12, 'active', 'gt'),
  ('gt-weight-transfer', 'Car Control', 'Heavy-Car Trail Braking & Kerbs', 'Use progressive trail braking to load the front axle and control aero pitch/bumpstops over kerbs in ~1,300 kg GT cars.', 'Smooth trail brake + controlled kerb load', 13, 'locked', 'gt'),
  ('gt-endurance-stint', 'Racecraft', 'Endurance Stint Consistency', 'Hold clean pace and predictable tyre/fuel balance across 20–60+ minute stints.', 'Clean stint delta < 0.6s', 14, 'locked', 'gt'),
  ('rally-pace-notes-rhythm', 'Stage Craft', 'Pace Notes, Vision & Stage Survival', 'Link blind crests and pacenote rhythm for clean, zero-terminal-damage point-to-point stage finishes.', 'Clean full-stage completion', 15, 'active', 'rally'),
  ('rally-left-foot-braking', 'Braking Technique', 'Rally Left-Foot Braking & Pitch Control', 'Use purposeful throttle-brake overlap to settle chassis pitch over crests, keep boost spooled, and rotate on loose grip.', 'Controlled LFB rotation on entry/crests', 16, 'active', 'rally'),
  ('rally-handbrake-hairpins', 'Car Control', 'Handbrake Hairpin Rotation', 'Execute crisp, brief handbrake taps to pivot tight hairpins and get straight back on power without stalling.', 'Crisp handbrake taps (< 0.8s) + fast exit', 17, 'locked', 'rally'),
  ('rally-loose-surface-slip', 'Surface Mastery', 'Gravel & Snow Slip-Angle Control', 'Maintain controlled yaw/drift angles on loose surfaces without scrubbing exit speed.', 'Controlled slip angle + clean drive', 18, 'locked', 'rally'),
  ('rally-jumps-landings', 'Stage Craft', 'Crests, Jumps & Landings', 'Balance pitch before takeoff and land with straight wheels to absorb impacts and preserve speed.', 'Straight-wheel landings', 19, 'locked', 'rally');
