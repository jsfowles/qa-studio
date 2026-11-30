-- Sessions and round numbers are worked out in src/server/round-intake.ts only.
-- Deployments older than November 30, 2026 relied on this trigger and can no longer store rounds.
DROP TRIGGER IF EXISTS qa_rounds_fill_session ON qa_rounds;
DROP FUNCTION IF EXISTS qa_rounds_fill_session();
DROP FUNCTION IF EXISTS qa_session_key(text, text, text);
