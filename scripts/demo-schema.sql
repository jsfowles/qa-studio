CREATE TABLE IF NOT EXISTS qa_demo_submissions (
  id text PRIMARY KEY,
  feedback jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS qa_demo_screenshots (
  submission_id text NOT NULL REFERENCES qa_demo_submissions (id) ON DELETE CASCADE,
  annotation_id uuid NOT NULL,
  content_type text NOT NULL,
  image bytea NOT NULL,
  PRIMARY KEY (submission_id, annotation_id)
);

CREATE TABLE IF NOT EXISTS qa_widget_codes (
  digest text PRIMARY KEY,
  project text NOT NULL,
  origin text NOT NULL,
  challenge text NOT NULL,
  session_exp bigint NOT NULL,
  valid_until timestamptz NOT NULL DEFAULT now() + interval '2 minutes'
);
