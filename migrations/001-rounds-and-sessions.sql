CREATE TABLE IF NOT EXISTS qa_widget_codes (
  digest text PRIMARY KEY,
  project text NOT NULL,
  origin text NOT NULL,
  challenge text NOT NULL,
  session_exp bigint NOT NULL,
  valid_until timestamptz NOT NULL DEFAULT now() + interval '2 minutes'
);

CREATE TABLE IF NOT EXISTS qa_projects (id text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS qa_reviews (
  project text REFERENCES qa_projects, ref text, title text, merged_at timestamptz,
  PRIMARY KEY(project, ref)
);
CREATE TABLE IF NOT EXISTS qa_rounds (
  id text PRIMARY KEY, project text NOT NULL, ref text NOT NULL, number integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), handed_at timestamptz,
  reviewer_name text, reviewer_email text, export jsonb NOT NULL,
  UNIQUE(project, ref, number), FOREIGN KEY(project,ref) REFERENCES qa_reviews
);
CREATE TABLE IF NOT EXISTS qa_comments (
  round_id text REFERENCES qa_rounds, id uuid, position integer NOT NULL, annotation jsonb NOT NULL,
  PRIMARY KEY(round_id,id)
);
CREATE TABLE IF NOT EXISTS qa_screenshots (
  round_id text, comment_id uuid, content_type text NOT NULL, image bytea NOT NULL,
  PRIMARY KEY(round_id,comment_id), FOREIGN KEY(round_id,comment_id) REFERENCES qa_comments
);
ALTER TABLE qa_widget_codes ADD COLUMN IF NOT EXISTS reviewer_name text;
ALTER TABLE qa_widget_codes ADD COLUMN IF NOT EXISTS reviewer_email text;
DO $migration$
BEGIN
 IF to_regclass('qa_demo_submissions') IS NULL THEN RETURN; END IF;
 LOCK TABLE qa_demo_submissions, qa_demo_screenshots IN ACCESS EXCLUSIVE MODE;
 INSERT INTO qa_projects SELECT DISTINCT feedback->'project'->>'id' FROM qa_demo_submissions ON CONFLICT DO NOTHING;
 INSERT INTO qa_reviews(project,ref) SELECT DISTINCT feedback->'project'->>'id', coalesce(feedback->'project'->>'pr','none') FROM qa_demo_submissions ON CONFLICT DO NOTHING;
 INSERT INTO qa_rounds(id,project,ref,number,created_at,export)
 SELECT id,feedback->'project'->>'id',coalesce(feedback->'project'->>'pr','none'),
 row_number() OVER(PARTITION BY feedback->'project'->>'id',coalesce(feedback->'project'->>'pr','none') ORDER BY created_at,id),
 created_at, feedback #- '{batch,annotations}' FROM qa_demo_submissions;
 INSERT INTO qa_comments SELECT s.id,(a.value->>'id')::uuid,a.ordinality,a.value FROM qa_demo_submissions s CROSS JOIN LATERAL jsonb_array_elements(feedback->'batch'->'annotations') WITH ORDINALITY a;
 INSERT INTO qa_screenshots SELECT submission_id,annotation_id,content_type,image FROM qa_demo_screenshots;
 DROP TABLE qa_demo_screenshots, qa_demo_submissions;
END $migration$;
-- Sessions group rounds by Linear ticket, then pull request, then branch. Round numbers count up per session.
-- Keep qa_session_key in step with sessionKey in src/server/dashboard.ts.
CREATE OR REPLACE FUNCTION qa_session_key(branch text, title text, ref text) RETURNS text
LANGUAGE sql IMMUTABLE AS $key$
  SELECT coalesce(
    upper(substring(branch FROM '(?:^|/)([A-Za-z]{2,5}-[0-9]+)(?:$|[-_/])')),
    substring(title FROM '\m([A-Z]{2,5}-[0-9]+)\M'),
    nullif(ref,'none'),
    regexp_replace(branch,'[^A-Za-z0-9_.-]+','-','g'),
    'none')
$key$;
DO $sessions$
BEGIN
 LOCK TABLE qa_rounds IN SHARE ROW EXCLUSIVE MODE;
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='qa_rounds' AND column_name='session') THEN RETURN; END IF;
 ALTER TABLE qa_rounds ADD COLUMN session text;
 UPDATE qa_rounds r SET session=qa_session_key(r.export->'project'->>'branch',p.title,r.ref)
 FROM qa_reviews p WHERE p.project=r.project AND p.ref=r.ref;
 ALTER TABLE qa_rounds ALTER COLUMN session SET NOT NULL;
 ALTER TABLE qa_rounds DROP CONSTRAINT IF EXISTS qa_rounds_project_ref_number_key;
 UPDATE qa_rounds r SET number=n.number FROM (
   SELECT id,row_number() OVER(PARTITION BY project,session ORDER BY created_at,number,id) AS number FROM qa_rounds
 ) n WHERE n.id=r.id;
 ALTER TABLE qa_rounds ADD CONSTRAINT qa_rounds_session_number UNIQUE(project,session,number);
END $sessions$;
-- A deployment from before sessions inserts rounds without one; key and number those here.
CREATE OR REPLACE FUNCTION qa_rounds_fill_session() RETURNS trigger LANGUAGE plpgsql AS $fill$
BEGIN
 IF NEW.session IS NULL THEN
  NEW.session := qa_session_key(NEW.export->'project'->>'branch',
    (SELECT title FROM qa_reviews WHERE project=NEW.project AND ref=NEW.ref), NEW.ref);
  NEW.number := (SELECT coalesce(max(number),0)+1 FROM qa_rounds WHERE project=NEW.project AND session=NEW.session);
 END IF;
 RETURN NEW;
END $fill$;
CREATE OR REPLACE TRIGGER qa_rounds_fill_session BEFORE INSERT ON qa_rounds
FOR EACH ROW EXECUTE FUNCTION qa_rounds_fill_session();
