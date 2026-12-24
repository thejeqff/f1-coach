-- Extend knowledge_docs for Coach-managed resources, full content editing, source URLs, and update timestamps.
-- Use constant defaults for SQLite/D1 ALTER TABLE ADD COLUMN compatibility.
ALTER TABLE knowledge_docs ADD COLUMN source_type TEXT NOT NULL DEFAULT 'user';
ALTER TABLE knowledge_docs ADD COLUMN full_content TEXT NOT NULL DEFAULT '';
ALTER TABLE knowledge_docs ADD COLUMN source_urls_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE knowledge_docs ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
UPDATE knowledge_docs SET updated_at = created_at WHERE updated_at = '';

-- Persist mid-turn approval modal state across serverless requests, reloads, and multi-device sync.
CREATE TABLE IF NOT EXISTS pending_coach_actions (
  id TEXT PRIMARY KEY,
  user_message_id TEXT NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('web_search', 'save_knowledge')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'expired')),
  payload_json TEXT NOT NULL,
  continuation_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pending_actions_status ON pending_coach_actions(status, created_at DESC);
