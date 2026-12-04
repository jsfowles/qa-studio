import { createHash } from "node:crypto";
import { feedbackSchema, type Annotation } from "@/widget/model.ts";
import { database } from "./database";
import { githubDetails, pullForBranch, pullForCommit } from "./github";
import type { Reviewer } from "./preview-access";

const ticketIn = (text: string | null | undefined, pattern: RegExp) =>
  text?.match(pattern)?.[1].toUpperCase();

const branchTicket = (branch?: string) => ticketIn(branch, /(?:^|\/)([a-z]{2,5}-\d+)(?=$|[-_/])/i);

/** Fallback session key when intake cannot reuse an existing session. */
export const sessionKey = (branch?: string, pr?: string, prTitle?: string | null) =>
  branchTicket(branch) ??
  ticketIn(prTitle, /\b([A-Z]{2,5}-\d+)\b/) ??
  pr ??
  (branch ? branch.replace(/[^\w.-]+/g, "-") : "none");

type PullRequests = { forBranch: typeof pullForBranch; forCommit: typeof pullForCommit; details: typeof githubDetails };
const github: PullRequests = { forBranch: pullForBranch, forCommit: pullForCommit, details: githubDetails };

export type RoundReceipt = { id: string; comments: number; rounds?: Record<string, string> } & (
  | {
      status: "created";
      project: string;
      session: string;
      number: number;
      ref: string;
      reviewer: Reviewer;
      annotations: Pick<Annotation, "comment" | "priority">[];
    }
  | { status: "duplicate" }
);

/**
 * Stores the export a reviewer sent from a preview as the next round of its session.
 * Sending the same comments again returns the first round. Null when the export is not from that preview.
 */
export const receiveRound = async (
  payload: unknown,
  from: { project: string; origin: string; byComment?: boolean },
  reviewer: Reviewer,
  pulls: PullRequests = github,
): Promise<RoundReceipt | null> => {
  // The widget also sends a prompt. The schema drops it, and the dashboard writes its own.
  const parsed = feedbackSchema.safeParse(payload);
  if (!parsed.success) return null;
  const feedback = parsed.data;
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
  const { branch, commit } = feedback.project;
  const { annotations, ...batch } = feedback.batch;
  if (new Set(annotations.map(item => item.id.toLowerCase())).size !== annotations.length) return null;
  // Images can arrive after the comments, so they are not part of what makes a round the same round.
  const comments = annotations.map((item) => ({ ...item, screenshot: null }));
  let found = null;
  if (!feedback.project.pr) {
    if (commit) found = await pulls.forCommit(project, commit);
    if (!found && branch) found = await pulls.forBranch(project, branch, commit ? "open" : "all");
  }
  const ref = feedback.project.pr ?? found?.ref ?? "none";
  const pr = found ?? (await pulls.details(project, ref));

  return database().begin(async (tx): Promise<RoundReceipt> => {
    await tx`INSERT INTO qa_projects VALUES (${project}) ON CONFLICT DO NOTHING`;
    // One round at a time per project, so round numbers within a session can't collide.
    await tx`SELECT id FROM qa_projects WHERE id=${project} FOR UPDATE`;
    // Compare the saved snapshots by comment ID so a retry can change page or ordering.
    const snapshots = Object.fromEntries(comments.map((item) => [item.id, item]));
    const inferRetry = from.byComment && reviewer.email !== null;
    const ids = Object.keys(snapshots);
    const matches = await tx<{ id: string; root: string; ids: string[] }[]>`SELECT r.id, coalesce(r.export->>'retryRoot',r.id) AS root, array_agg(c.annotation->>'id') AS ids
      FROM qa_rounds r JOIN qa_comments c ON c.round_id=r.id
      WHERE r.project=${project} AND r.reviewer_email IS NOT DISTINCT FROM ${reviewer.email}
        AND EXISTS (SELECT 1 FROM qa_comments hit WHERE hit.round_id=r.id
          AND hit.id IN ${tx(inferRetry ? ids : [comments[0].id])})
      GROUP BY r.id
      HAVING count(*) BETWEEN ${inferRetry ? 1 : comments.length} AND ${comments.length}
        AND bool_and((c.annotation || '{"screenshot":null}'::jsonb) IS NOT DISTINCT FROM
          (${tx.json(snapshots)}::jsonb -> (c.annotation->>'id')))
      ORDER BY r.created_at,r.number,r.id`;
    const exact = matches.find(match => match.ids.length === comments.length);
    if (exact) return { id: exact.id, comments: comments.length, status: "duplicate" };

    const owners = matches.flatMap(match => match.ids.map(comment => [comment, match.id] as const));
    const rounds = Object.fromEntries(owners);
    // Recombine earlier splits only when intake recorded that they belonged to the same retry.
    const root = matches[0]?.root;
    const split = !!root && matches.every(match => match.root === root) && Object.keys(rounds).length === owners.length;
    const added = split ? annotations.filter(item => !rounds[item.id]) : annotations;
    if (!added.length) return { id: matches[matches.length - 1].id, comments: comments.length, status: "duplicate", rounds };
    const addedComments = added.map(item => snapshots[item.id]);
    const id = createHash("sha256")
      .update(JSON.stringify([reviewer.email, feedback.project, addedComments]))
      .digest("hex");
    if (split) for (const item of added) rounds[item.id] = id;
    const receipt = { id, comments: added.length, ...(split ? { rounds } : {}) };

    const [review] = await tx<{ title: string | null }[]>`
      INSERT INTO qa_reviews(project,ref,title,merged_at,author) VALUES (${project},${ref},${pr?.title ?? null},${pr?.merged ?? null},${pr?.author ?? null})
      ON CONFLICT(project,ref) DO UPDATE SET title=coalesce(excluded.title,qa_reviews.title),merged_at=coalesce(excluded.merged_at,qa_reviews.merged_at),
        author=coalesce(excluded.author,qa_reviews.author)
      RETURNING title`;
    let session = branchTicket(branch);
    if (!session) {
      const [history] = await tx<{ session: string }[]>`SELECT r.session FROM qa_rounds r WHERE r.project=${project} AND (
          (ref=${ref} AND ref<>'none') OR
          (ref='none' AND export->'project'->>'branch'=${branch ?? null}
            AND NOT EXISTS (SELECT 1 FROM qa_rounds linked WHERE linked.project=r.project
              AND linked.session=r.session AND linked.ref NOT IN ('none',${ref}))))
        ORDER BY (ref<>'none') DESC,created_at DESC,number DESC,id LIMIT 1`;
      session = history?.session ?? sessionKey(branch, ref === "none" ? undefined : ref, review.title);
      if (!history && branch && ref === "none") {
        const base = session;
        const rows = await tx<{ session: string }[]>`SELECT DISTINCT session FROM qa_rounds
          WHERE project=${project} AND (session=${base} OR starts_with(session,${base + "~"}))`;
        const occupied = new Set(rows.map(row => row.session));
        for (let suffix = 2; occupied.has(session); suffix++) session = base + "~" + suffix;
      }
    }
    const [round] = await tx<{ session: string; number: number }[]>`INSERT INTO qa_rounds(id,project,ref,session,number,reviewer_name,reviewer_email,export)
      SELECT ${id},${project},${ref},${session},coalesce(max(number),0)+1,${reviewer.name},${reviewer.email},${tx.json({ ...feedback, batch, ...(split ? { retryRoot: root } : {}) })}::jsonb
      FROM qa_rounds WHERE project=${project} AND session=${session} ON CONFLICT(id) DO NOTHING RETURNING session,number`;
    if (!round) return { ...receipt, status: "duplicate" };
    await tx`INSERT INTO qa_comments (round_id, id, position, annotation)
      SELECT ${id}, (annotation->>'id')::uuid, ordinality - 1, annotation
      FROM jsonb_array_elements(${tx.json(addedComments)}::jsonb) WITH ORDINALITY AS comments(annotation, ordinality)`;
    const images = added.flatMap(({ id: comment, screenshot }) => {
      if (!screenshot) return [];
      const [header, bytes] = screenshot.split(",");
      return [{ round_id: id, comment_id: comment, content_type: header.slice(5, -7), image: Buffer.from(bytes, "base64") }];
    });
    if (images.length) await tx`INSERT INTO qa_screenshots ${tx(images)}`;
    return { ...receipt, status: "created", project, ...round, ref, reviewer,
      annotations: added.map(({ comment, priority }) => ({ comment, priority })) };
  });
};

export const imageLimit = 2_000_000;

/**
 * Sets the image for a comment when the reviewer sent its round from this preview in the last day.
 * An image already there is replaced only until the round is handed off.
 * False when there is no such comment.
 */
export const attachImage = async (
  target: { round: string; comment: string; project: string; origin: string },
  reviewer: Reviewer,
  image: { type: string; bytes: Buffer },
) => database().begin(async (tx) => {
  const [found] = await tx<{ preview: string | null }[]>`SELECT r.export->'project'->>'previewUrl' AS preview
    FROM qa_rounds r JOIN qa_comments c ON c.round_id=r.id
    WHERE r.id=${target.round} AND c.id=${target.comment} AND r.project=${target.project}
      AND r.reviewer_email IS NOT DISTINCT FROM ${reviewer.email} AND r.created_at > now() - interval '1 day'
    FOR UPDATE OF r`;
  if (!found || URL.parse(found.preview ?? "")?.origin !== target.origin) return false;
  await tx`INSERT INTO qa_screenshots VALUES (${target.round},${target.comment},${image.type},${image.bytes})
    ON CONFLICT (round_id,comment_id) DO UPDATE SET content_type=excluded.content_type, image=excluded.image
    WHERE (SELECT handed_at IS NULL FROM qa_rounds WHERE id=excluded.round_id)`;
  return true;
});

export const iconLimit = 100_000;
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const isPng = (bytes: Buffer) => bytes.subarray(0, 8).equals(pngSignature);

/** Keeps the latest icon read from a project's preview. False when the project isn't on the dashboard. */
export const saveIcon = async (project: string, icon: { bytes: Buffer; source: string }) => {
  const saved = await database()`UPDATE qa_projects SET icon=${icon.bytes}, icon_source=${icon.source}, icon_at=now() WHERE id=${project}`;
  return saved.count > 0;
};
