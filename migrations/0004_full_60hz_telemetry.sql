-- Full 60 Hz R2 telemetry tracking, partial-file size tracking, and lap-level 60 Hz pedal/input metrics
ALTER TABLE sessions ADD COLUMN trace_resolution TEXT NOT NULL DEFAULT 'adaptive_650';
ALTER TABLE sessions ADD COLUMN source_file_size INTEGER NOT NULL DEFAULT 0;
ALTER TABLE laps ADD COLUMN input_metrics_json TEXT NOT NULL DEFAULT '{}';
