import { z } from "zod";
import { database } from "./database";
import { isProjectPreview } from "./projects";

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
});
/** What an agent saw when it checked a comment's fix on a preview. */
export type CheckOff = z.infer<typeof evidenceSchema>;

export const roundRequestSchema = z.object({ round: z.string().min(1).max(100).describe("The round's id.") });
export const checkOffsSchema = roundRequestSchema.extend({
  fetchedAt: z.iso.datetime().describe("The fetchedAt value get_round returned."),
  checkOffs: z
    .array(evidenceSchema.extend({ comment: z.uuid().describe("The comment's id from get_round.") }))
    .min(1)
    .max(500),
});

const iso = (at: Date | null) => at?.toISOString() ?? null;

/** A round and where each of its comments stands, for an agent about to check fixes. */
export const roundForAgent = async (id: string) => {
  const db = database();
  // Preserve the database precision when the agent sends this timestamp back.
  const [round] = await db`SELECT project, session, number, export->'batch'->>'title' AS title,
    export->'project'->>'previewUrl' AS reviewed,
    to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS fetched
    FROM qa_rounds WHERE id=${id}`;
  if (!round) return null;
  const comments = await db`SELECT id, annotation, done_at, check_off, reopened_at
    FROM qa_comments WHERE round_id=${id} ORDER BY position`;
  return {
    round: { id, project: round.project, session: round.session, number: round.number, title: round.title, reviewedAt: round.reviewed },
    fetchedAt: round.fetched as string,
    comments: comments.map(({ id, annotation, done_at, check_off, reopened_at }, index) => ({
      n: index + 1,
      id: id as string,
      state: done_at ? "done" : "open",
      comment: annotation.comment as string,
      priority: annotation.priority as string,
      page: annotation.capture.url as string,
      viewport: { width: annotation.capture.viewport.width as number, height: annotation.capture.viewport.height as number },
      doneAt: iso(done_at),
      reopenedAt: iso(reopened_at),
      // After a reopen this is the check-off the reviewer disagreed with.
      checkOff: check_off as CheckOff | null,
    })),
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
 * A comment that is already done is left as it is, so sending the same check-offs twice changes nothing.
 */
export const submitCheckOffs = ({ round, fetchedAt, checkOffs }: z.infer<typeof checkOffsSchema>) =>
  database().begin(async (tx) => {
    const [found] = await tx`SELECT project, ${fetchedAt}::timestamptz > now() AS ahead FROM qa_rounds WHERE id=${round}`;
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
      const [saved] = await tx`UPDATE qa_comments SET done_at=now(), check_off=${tx.json(evidence)}
        WHERE round_id=${round} AND id=${comment} AND done_at IS NULL
          AND (reopened_at IS NULL OR reopened_at < ${fetchedAt}::timestamptz)
        RETURNING done_at`;
      if (saved) {
        settle({ outcome: "done", doneAt: saved.done_at.toISOString() });
        continue;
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
    return { results };
  });

/** A reviewer disagrees with a check-off: the comment is open again and keeps the evidence it had. */
export const reopenComment = async (round: string, comment: string) => {
  const rows = await database()`UPDATE qa_comments SET done_at=NULL, reopened_at=now()
    WHERE round_id=${round} AND id=${comment} AND done_at IS NOT NULL RETURNING id`;
  return rows.length > 0;
};
