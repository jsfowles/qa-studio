-- The latest site icon a reviewer's browser read from the project's preview, as a 64px PNG.
-- icon_source fingerprints the file it came from, so projects that ship the same icon can be spotted.
ALTER TABLE qa_projects ADD COLUMN IF NOT EXISTS icon bytea;
ALTER TABLE qa_projects ADD COLUMN IF NOT EXISTS icon_source text;
ALTER TABLE qa_projects ADD COLUMN IF NOT EXISTS icon_at timestamptz;
