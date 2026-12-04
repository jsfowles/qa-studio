import { z } from "zod";
import { exactCommentPath } from "@/app/dashboard/format";
import type { Annotation } from "@/widget/model";
import { commentEvidence, previewContext } from "@/widget/round-prompt";
import { previousCheckOffs, roundPreview } from "./dashboard";
import { database } from "./database";
import { isProjectPreview } from "./projects";
import { claimRoundCompletion, scheduleRoundNotification } from "./round-notifications";

const evidenceSchema = z.object({
  url: z.url({ protocol: /^https$/ }).max(4000).describe("The preview page you tested, as loaded in the browser."),
  viewport: z
    .object({ width: z.int().min(200).max(10000), height: z.int().min(200).max(10000) })
    .describe("The browser viewport you tested at, in CSS pixels."),
  result: z.string().trim().min(1).max(2000).describe("What you observed that shows the fix works."),
  interaction: z.string().trim().min(1).max(2000).optional().describe("What you did on the page, such as a hover or click."),
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .optional()
    .describe("The commit the preview was built from, if you know it. Saved as reported."),
  source: z
    .object({
      commit: z.string().regex(/^[0-9a-f]{40}$/).describe("The full Git commit SHA containing the fix."),
      path: z
        .string()
        .max(4096)
        .regex(/^[^\\\p{Cc}\p{Cs}]+$/u)
        .refine((path) => path.split("/").every((part) => part !== "" && part !== "." && part !== ".."))
        .describe("The file path from the project repository root, using forward slashes."),
      line: z.int().min(1).describe("The one-based line number in that commit."),
    })
    .optional()
    .describe("For a code fix, record the exact source location you verified in Git. Omit it for checks without a verified code location."),
});
/** What an agent saw when it checked a comment's fix on a preview. */
export type CheckOff = z.infer<typeof evidenceSchema>;

const roundIdSchema = z.object({ round: z.string().min(1).max(100).describe("The round's id.") });
export const roundRequestSchema = roundIdSchema.extend({
  comment: z.uuid().optional().describe("A comment's id from get_round. Include it to read that comment's saved preview evidence."),
});
export const checkOffsSchema = roundIdSchema.extend({
  fetchedAt: z.iso.datetime().describe("The fetchedAt value get_round returned."),
  checkOffs: z
    .array(evidenceSchema.extend({ comment: z.uuid().describe("The comment's id from get_round.") }))
    .min(1)
    .max(500),
});

const iso = (at: Date | null) => at?.toISOString() ?? null;

type SavedComment = { id: string; annotation: Annotation; done_at: Date | null; reopened_at: Date | null; check_off: CheckOff | null };

const agentComment = ({ id, annotation, done_at, check_off, reopened_at }: SavedComment, index: number) => ({
  n: index + 1,
  id,
  state: done_at ? "done" : "open",
  comment: annotation.comment,
  priority: annotation.priority,
  page: annotation.capture.url,
  viewport: { width: annotation.capture.viewport.width, height: annotation.capture.viewport.height },
  doneAt: iso(done_at),
  reopenedAt: iso(reopened_at),
  // After a reopen this is the check-off the reviewer disagreed with.
  checkOff: check_off,
});

/** A round and where each of its comments stands, for an agent about to check fixes. */
export const roundForAgent = async (id: string, comment: string | undefined, origin: string) => {
  const db = database();
  // Preserve the database precision when the agent sends this timestamp back.
  const [round] = await db`SELECT project, session, number, export->'batch'->>'title' AS title,
    export->'project'->>'previewUrl' AS reviewed,
    to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS fetched
    FROM qa_rounds WHERE id=${id}`;
  if (!round) return null;
  const summary = {
    round: { id, project: round.project, session: round.session, number: round.number, title: round.title, reviewedAt: round.reviewed },
    fetchedAt: round.fetched as string,
  };
  const comments = await db<SavedComment[]>`SELECT id, annotation, done_at, check_off, reopened_at
    FROM qa_comments WHERE round_id=${id} ${comment ? db`AND id=${comment}` : db``} ORDER BY position`;
  if (!comment) return { ...summary, comments: comments.map(agentComment) };
  if (!comments.length) return { error: "Comment not found." };

  const saved = await roundPreview(id, comment);
  if (!saved) return null;
  const [item] = saved.feedback.batch.annotations;
  if (!item) return { error: "Comment not found." };
  const evidence = commentEvidence(item);
  const checks = await previousCheckOffs(saved);
  return {
    ...summary,
    preview: previewContext(saved.feedback.project),
    comments: [{
      ...agentComment(comments[0], saved.commentOffset),
      dashboardUrl: new URL(exactCommentPath(saved, item.id), origin).href,
      previousCheckOffs: checks[item.id],
      previewEvidence: { ...evidence, image: evidence.image ? { available: true, ...evidence.image } : undefined },
    }],
  };
};

type Outcome =
  | { outcome: "done"; doneAt: string }
  | { outcome: "already_done"; doneAt: string; checkOff: CheckOff | null }
  | { outcome: "conflict"; reason: string; reopenedAt: string | null }
  | { outcome: "rejected"; reason: string }
  | { outcome: "not_found" };

/**
 * Marks each comment done whose fix an agent saw pass on a preview, and says what happened to each.
 * A later submission can supply a missing source location for the same check-off.
 */
export const submitCheckOffs = async ({ round, fetchedAt, checkOffs }: z.infer<typeof checkOffsSchema>) => {
  const saved = await database().begin(async (tx) => {
    const [found] = await tx`SELECT project, handed_at, ${fetchedAt}::timestamptz > now() AS ahead
      FROM qa_rounds WHERE id=${round} FOR UPDATE`;
    if (!found) return null;
    // A time that has not happened yet would let a check-off override any reopen.
    if (found.ahead) return { error: "fetchedAt is in the future. Send the value get_round returned." };
    const results: ({ comment: string } & Outcome)[] = [];
    for (const { comment, ...evidence } of checkOffs) {
      const settle = (outcome: Outcome) => results.push({ comment, ...outcome });
      if (!isProjectPreview(found.project, new URL(evidence.url).origin)) {
        settle({ outcome: "rejected", reason: "The URL is not a preview of this project. The comment stays open." });
        continue;
      }
      const [saved] = await tx`UPDATE qa_comments SET done_at=statement_timestamp(), check_off=${tx.json(evidence)}
        WHERE round_id=${round} AND id=${comment} AND done_at IS NULL
          AND (reopened_at IS NULL OR reopened_at < ${fetchedAt}::timestamptz)
        RETURNING done_at`;
      if (saved) {
        settle({ outcome: "done", doneAt: saved.done_at.toISOString() });
        continue;
      }
      if (evidence.source) {
        const [linked] = await tx`UPDATE qa_comments SET check_off=jsonb_set(check_off, '{source}', ${tx.json(evidence.source)})
          WHERE round_id=${round} AND id=${comment} AND done_at <= ${fetchedAt}::timestamptz
            AND check_off->>'url'=${evidence.url} AND check_off->>'source' IS NULL
            AND check_off->>'commit' IS NOT DISTINCT FROM ${evidence.commit ?? null}
          RETURNING done_at, check_off`;
        if (linked) {
          settle({ outcome: "already_done", doneAt: iso(linked.done_at)!, checkOff: linked.check_off });
          continue;
        }
      }
      const [current] = await tx`SELECT done_at, check_off, reopened_at FROM qa_comments WHERE round_id=${round} AND id=${comment}`;
      if (!current) settle({ outcome: "not_found" });
      else if (current.done_at)
        settle({ outcome: "already_done", doneAt: current.done_at.toISOString(), checkOff: current.check_off });
      else
        settle({
          outcome: "conflict",
          reason: "A reviewer reopened this comment. Fetch the round again before checking it off.",
          reopenedAt: iso(current.reopened_at),
        });
    }
    const completed = found.handed_at && results.some(result => result.outcome === "done")
      ? await claimRoundCompletion(tx, round)
      : undefined;
    return { results, completed };
  });
  if (!saved || "error" in saved) return saved;
  if (saved.completed) scheduleRoundNotification({ ...saved.completed, event: "completed" });
  return { results: saved.results };
};

/** A reviewer disagrees with a check-off: the comment is open again and keeps the evidence it had. */
export const reopenComment = (round: string, comment: string) =>
  database().begin(async (tx) => {
    await tx`SELECT id FROM qa_rounds WHERE id=${round} FOR UPDATE`;
    const rows = await tx`UPDATE qa_comments SET done_at=NULL, reopened_at=statement_timestamp()
      WHERE round_id=${round} AND id=${comment} AND done_at IS NOT NULL RETURNING id`;
    return rows.length > 0;
  });
