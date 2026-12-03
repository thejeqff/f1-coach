-- Allow users to attach custom status/notes (e.g. "DNF / Failed attempt") to telemetry sessions
ALTER TABLE sessions ADD COLUMN user_notes TEXT NOT NULL DEFAULT '';
