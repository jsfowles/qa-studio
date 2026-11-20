CREATE TABLE IF NOT EXISTS qa_batches (
  id uuid PRIMARY KEY,
  author_id text NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS qa_jobs (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL UNIQUE REFERENCES qa_batches(id),
  state text NOT NULL CHECK (state IN ('queued','claimed','running','completed','failed','needs_attention')),
  lease_id uuid,
  lease_until timestamptz,
  worker_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS qa_jobs_state ON qa_jobs (state, created_at);
CREATE TABLE IF NOT EXISTS qa_events (
  id bigserial PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES qa_batches(id),
  at timestamptz NOT NULL,
  actor text NOT NULL,
  text text NOT NULL
);
