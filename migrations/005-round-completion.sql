ALTER TABLE qa_rounds ADD COLUMN IF NOT EXISTS completion_notified_at timestamptz;
