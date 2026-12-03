-- Index for fast duplicate filename checks on telemetry uploads
CREATE INDEX IF NOT EXISTS idx_sessions_filename_lower ON sessions(LOWER(filename));
CREATE INDEX IF NOT EXISTS idx_sessions_dedupe ON sessions(LOWER(filename), recorded_at);
