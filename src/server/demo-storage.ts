import type { parseDemoFeedback } from "./demo-feedback";
import { database } from "./database";
import { githubDetails, pullForBranch, sessionKey } from "./dashboard";

type Submission = NonNullable<ReturnType<typeof parseDemoFeedback>>;
export type Reviewer = { name: string | null; email: string | null };
export const saveDemoFeedback = async (
  { id, feedback }: Submission,
  reviewer: Reviewer
) => {
  const project = feedback.project.id;
  const { branch } = feedback.project;
  const found = !feedback.project.pr && branch ? await pullForBranch(project, branch) : null;
  const ref = feedback.project.pr ?? found?.ref ?? "none";
  const pr = found ?? (await githubDetails(project, ref));
  const { annotations, ...batch } = feedback.batch;
  return database().begin(async (tx) => {
    await tx`INSERT INTO qa_projects VALUES (${project}) ON CONFLICT DO NOTHING`;
    // One submission at a time per project, so round numbers within a session can't collide.
    await tx`SELECT id FROM qa_projects WHERE id=${project} FOR UPDATE`;
    // Fall back to the stored title when GitHub doesn't answer, so the round lands in the same session.
    const [stored] = await tx`SELECT title FROM qa_reviews WHERE project=${project} AND ref=${ref}`;
    const session = sessionKey(branch, ref === "none" ? undefined : ref, pr?.title ?? stored?.title);
    await tx`INSERT INTO qa_reviews(project,ref,title,merged_at) VALUES (${project},${ref},${
      pr?.title ?? null
    },${pr?.merged ?? null})
      ON CONFLICT(project,ref) DO UPDATE SET title=coalesce(excluded.title,qa_reviews.title),merged_at=coalesce(excluded.merged_at,qa_reviews.merged_at)`;
    const inserted =
      await tx`INSERT INTO qa_rounds(id,project,ref,session,number,reviewer_name,reviewer_email,export)
      SELECT ${id},${project},${ref},${session},coalesce(max(number),0)+1,${
        reviewer.name
      },${reviewer.email},${tx.json({ ...feedback, batch })}::jsonb
      FROM qa_rounds WHERE project=${project} AND session=${session} ON CONFLICT(id) DO NOTHING RETURNING id`;
    if (!inserted.length) return "duplicate";
    for (const [position, item] of annotations.entries()) {
      await tx`INSERT INTO qa_comments VALUES (${id},${
        item.id
      },${position},${tx.json({ ...item, screenshot: null })}::jsonb)`;
      if (item.screenshot) {
        const [header, bytes] = item.screenshot.split(",");
        await tx`INSERT INTO qa_screenshots VALUES (${id},${
          item.id
        },${header.slice(5, -7)},${Buffer.from(bytes, "base64")})`;
      }
    }
    return "created";
  });
};
