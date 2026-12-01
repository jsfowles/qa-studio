-- A comment is open until an agent checks it off. Only the latest check-off's evidence is kept.
ALTER TABLE qa_comments ADD COLUMN IF NOT EXISTS done_at timestamptz;
ALTER TABLE qa_comments ADD COLUMN IF NOT EXISTS check_off jsonb;
ALTER TABLE qa_comments ADD COLUMN IF NOT EXISTS reopened_at timestamptz;
