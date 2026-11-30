import { neon } from "@neondatabase/serverless";
import type { parseDemoFeedback } from "./demo-feedback";

type DemoSubmission = NonNullable<ReturnType<typeof parseDemoFeedback>>;

type StoredSubmission = {
  id: string;
  created_at: string;
  json: string | null;
};

export const listDemoFeedback = async (databaseUrl: string, selectedId?: string) => {
  const sql = neon(databaseUrl);
  return await sql`
    SELECT id, created_at::text,
           CASE WHEN id = COALESCE(${selectedId ?? null}, (
             SELECT id FROM qa_demo_submissions ORDER BY created_at DESC, id LIMIT 1
           )) THEN jsonb_pretty(feedback) END AS json
    FROM qa_demo_submissions
    ORDER BY created_at DESC, id
  ` as StoredSubmission[];
};

export const saveDemoFeedback = async (databaseUrl: string, { id, feedback }: DemoSubmission) => {
  const screenshots = feedback.batch.annotations.flatMap(({ id: annotationId, screenshot }) => {
    if (!screenshot) return [];
    const [header, base64] = screenshot.split(",");
    return [{ annotationId, contentType: header.slice(5, -7), base64 }];
  });
  const data = {
    ...feedback,
    batch: {
      ...feedback.batch,
      annotations: feedback.batch.annotations.map(({ screenshot, ...annotation }) => ({
        ...annotation,
        screenshot: null,
      })),
    },
  };

  const sql = neon(databaseUrl);
  // Serialize the quota check so simultaneous requests cannot overfill the shared demo.
  const [, [result]] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext('qa_demo_submissions'))`,
    sql`
      WITH stored AS (
        INSERT INTO qa_demo_submissions (id, feedback)
        SELECT ${id}, ${JSON.stringify(data)}::jsonb
        WHERE (SELECT count(*) FROM qa_demo_submissions) < 25
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      ),
      attachments AS (
        INSERT INTO qa_demo_screenshots (submission_id, annotation_id, content_type, image)
        SELECT stored.id, attachment."annotationId", attachment."contentType", decode(attachment.base64, 'base64')
        FROM stored, jsonb_to_recordset(${JSON.stringify(screenshots)}::jsonb)
          AS attachment ("annotationId" uuid, "contentType" text, base64 text)
      )
      SELECT EXISTS (SELECT 1 FROM stored) AS inserted,
             EXISTS (SELECT 1 FROM qa_demo_submissions WHERE id = ${id}) AS existing
    `,
  ]);
  return result.inserted ? "created" : result.existing ? "duplicate" : "full";
};
