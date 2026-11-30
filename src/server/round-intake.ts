import { createHash } from "node:crypto";
import { z } from "zod";
import { feedbackSchema } from "../widget/model.ts";
import { database } from "./database";
import { githubDetails, pullForBranch } from "./dashboard";
import type { Reviewer } from "./preview-access";

const exportSchema = feedbackSchema.extend({ prompt: z.string().optional() });

const ticketIn = (text: string | null | undefined, pattern: RegExp) =>
  text?.match(pattern)?.[1].toUpperCase();

/** Which session a round joins: its ticket, else its pull request, else its branch. */
export const sessionKey = (branch?: string, pr?: string, prTitle?: string | null) =>
  ticketIn(branch, /(?:^|\/)([a-z]{2,5}-\d+)(?=$|[-_/])/i) ??
  ticketIn(prTitle, /\b([A-Z]{2,5}-\d+)\b/) ??
  pr ??
  (branch ? branch.replace(/[^\w.-]+/g, "-") : "none");

type PullRequests = { forBranch: typeof pullForBranch; details: typeof githubDetails };
const github: PullRequests = { forBranch: pullForBranch, details: githubDetails };

export type Receipt = { status: "created" | "duplicate"; id: string; comments: number };

/**
 * Stores the export a reviewer sent from a preview as the next round of its session.
 * Sending the same comments again returns the first round. Null when the export is not from that preview.
 */
export const receiveRound = async (
  payload: unknown,
  from: { project: string; origin: string },
  reviewer: Reviewer,
  pulls: PullRequests = github,
): Promise<Receipt | null> => {
  const parsed = exportSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { prompt: _fromBrowser, ...feedback } = parsed.data;
  const fromPreview = (value: string) => new URL(value).origin === from.origin;
  if (
    feedback.project.id !== from.project ||
    feedback.batch.projectId !== from.project ||
    !fromPreview(feedback.project.previewUrl) ||
    !feedback.project.origins.every(fromPreview) ||
    !feedback.batch.annotations.every((item) => fromPreview(item.capture.url))
  ) {
    return null;
  }

  const { project } = from;
  const { branch } = feedback.project;
  const { annotations, ...batch } = feedback.batch;
  // Images can arrive after the comments, so they are not part of what makes a round the same round.
  const id = createHash("sha256")
    .update(JSON.stringify([feedback.project, annotations.map((item) => ({ ...item, screenshot: null }))]))
    .digest("hex");

  const found = !feedback.project.pr && branch ? await pulls.forBranch(project, branch) : null;
  const ref = feedback.project.pr ?? found?.ref ?? "none";
  const pr = found ?? (await pulls.details(project, ref));

  const status = await database().begin(async (tx) => {
    await tx`INSERT INTO qa_projects VALUES (${project}) ON CONFLICT DO NOTHING`;
    // One round at a time per project, so round numbers within a session can't collide.
    await tx`SELECT id FROM qa_projects WHERE id=${project} FOR UPDATE`;
    // Fall back to the stored title when GitHub doesn't answer, so the round lands in the same session.
    const [stored] = await tx`SELECT title FROM qa_reviews WHERE project=${project} AND ref=${ref}`;
    const session = sessionKey(branch, ref === "none" ? undefined : ref, pr?.title ?? stored?.title);
    await tx`INSERT INTO qa_reviews(project,ref,title,merged_at) VALUES (${project},${ref},${pr?.title ?? null},${pr?.merged ?? null})
      ON CONFLICT(project,ref) DO UPDATE SET title=coalesce(excluded.title,qa_reviews.title),merged_at=coalesce(excluded.merged_at,qa_reviews.merged_at)`;
    const inserted = await tx`INSERT INTO qa_rounds(id,project,ref,session,number,reviewer_name,reviewer_email,export)
      SELECT ${id},${project},${ref},${session},coalesce(max(number),0)+1,${reviewer.name},${reviewer.email},${tx.json({ ...feedback, batch })}::jsonb
      FROM qa_rounds WHERE project=${project} AND session=${session} ON CONFLICT(id) DO NOTHING RETURNING id`;
    if (!inserted.length) return "duplicate" as const;
    for (const [position, item] of annotations.entries()) {
      await tx`INSERT INTO qa_comments VALUES (${id},${item.id},${position},${tx.json({ ...item, screenshot: null })}::jsonb)`;
      if (item.screenshot) {
        const [header, bytes] = item.screenshot.split(",");
        await tx`INSERT INTO qa_screenshots VALUES (${id},${item.id},${header.slice(5, -7)},${Buffer.from(bytes, "base64")})`;
      }
    }
    return "created" as const;
  });
  return { status, id, comments: annotations.length };
};

export const imageTypes = ["image/png", "image/jpeg", "image/webp"];
export const imageLimit = 2_000_000;

/**
 * Sets the image for one comment of a round, when the same reviewer sent that round for that project in the last day.
 * An image already there is replaced only until the round is handed off.
 * False when there is no such comment.
 */
export const attachImage = async (
  target: { round: string; comment: string; project: string },
  reviewer: Reviewer,
  image: { type: string; bytes: Buffer },
) => {
  const db = database();
  const [found] = await db`SELECT 1 FROM qa_rounds r JOIN qa_comments c ON c.round_id=r.id
    WHERE r.id=${target.round} AND c.id=${target.comment} AND r.project=${target.project}
      AND r.reviewer_email IS NOT DISTINCT FROM ${reviewer.email} AND r.created_at > now() - interval '1 day'`;
  if (!found) return false;
  await db`INSERT INTO qa_screenshots VALUES (${target.round},${target.comment},${image.type},${image.bytes})
    ON CONFLICT (round_id,comment_id) DO UPDATE SET content_type=excluded.content_type, image=excluded.image
    WHERE (SELECT handed_at IS NULL FROM qa_rounds WHERE id=excluded.round_id)`;
  return true;
};
