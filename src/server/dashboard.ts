import { issueImagePass } from "./auth";
import type { CheckOff } from "./check-offs";
import { database } from "./database";
import { githubDetails, pullForBranch } from "./github";
import { projectBrief } from "./projects";
import { roundPrompt } from "@/widget/round-prompt";
import { isCommentId, isRoundId } from "@/widget/round-view";
import type { Annotation, FeedbackFile } from "@/widget/model";

export type Round = {
  id: string;
  number: number;
  project: string;
  ref: string;
  session: string;
  branch: string | null;
  /** The preview page the round was sent from. */
  preview: string | null;
  created: string;
  handed: boolean;
  handedAt?: string | null;
  reviewer: string | null;
  title: string;
  count: number;
  priorities: Record<Annotation["priority"], number>;
  openCount: number;
  openPriorities: Round["priorities"];
  firstHigh: string | null;
  pr_title: string | null;
  pr_author: string | null;
  merged: string | null;
  commit?: string | null;
  deploy?: string | null;
};
export type ListedProject = { id: string; hasIcon: boolean; iconSource: string | null };
export const listProjects = () =>
  database()<ListedProject[]>`
    SELECT id, icon IS NOT NULL AS "hasIcon", icon_source AS "iconSource" FROM qa_projects ORDER BY id`;
export const getProjectIcon = async (project: string) => {
  const [row] = await database()<{ icon: Buffer | null }[]>`SELECT icon FROM qa_projects WHERE id=${project}`;
  return row?.icon;
};
export const listRounds = (project?: string, session?: string) => {
  const db = database();
  return db<Round[]>`
  SELECT r.id,r.number,r.project,r.ref,r.session,r.export->'project'->>'branch' AS branch,r.export->'project'->>'previewUrl' AS preview,r.created_at::text AS created,r.handed_at IS NOT NULL AS handed,
    coalesce(r.reviewer_name,r.reviewer_email) AS reviewer,r.export->'batch'->>'title' AS title,
    c.count,c.priorities,c.open_count AS "openCount",c.open_priorities AS "openPriorities",
    c.first_high AS "firstHigh",
    ${session === undefined ? db`` : db`r.handed_at::text AS "handedAt",r.export->'project'->>'commit' AS commit,r.export->'project'->>'deploy' AS deploy,`}
    p.title AS pr_title,p.author AS pr_author,p.merged_at::text AS merged
    FROM qa_rounds r JOIN qa_reviews p USING(project,ref)
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS count, jsonb_build_object(
        'high', count(*) FILTER (WHERE annotation->>'priority'='high'),
        'medium', count(*) FILTER (WHERE annotation->>'priority'='medium'),
        'low', count(*) FILTER (WHERE annotation->>'priority'='low')
      ) AS priorities,
      count(*) FILTER (WHERE done_at IS NULL)::int AS open_count,
      jsonb_build_object(
        'high', count(*) FILTER (WHERE done_at IS NULL AND annotation->>'priority'='high'),
        'medium', count(*) FILTER (WHERE done_at IS NULL AND annotation->>'priority'='medium'),
        'low', count(*) FILTER (WHERE done_at IS NULL AND annotation->>'priority'='low')
      ) AS open_priorities,
      (array_agg(annotation->>'comment' ORDER BY position,id)
        FILTER (WHERE done_at IS NULL AND annotation->>'priority'='high'))[1] AS first_high
      FROM qa_comments WHERE round_id=r.id
    ) c
    WHERE true
      ${project === undefined ? db`` : db`AND r.project=${project}`}
      ${session === undefined ? db`` : db`AND r.session=${session}`}
    ORDER BY r.created_at DESC,r.number DESC`;
};
/** A comment as the dashboard lists it. `done` is when an agent checked it off, with what the agent saw. */
type ListedComment = Annotation & {
  image: boolean;
  done: string | null;
  checkOff: CheckOff | null;
  reopenedAt: string | null;
  previousCheckOff: CheckOff | null;
};
export const roundComments = async (id: string): Promise<ListedComment[]> => {
  const rows = await database()`
    SELECT c.annotation, s.comment_id IS NOT NULL AS image, c.done_at::text AS done,
      c.reopened_at::text AS "reopenedAt", c.check_off
    FROM qa_comments c LEFT JOIN qa_screenshots s ON s.round_id=c.round_id AND s.comment_id=c.id
    WHERE c.round_id=${id} ORDER BY c.position`;
  return rows.map(({ annotation, image, done, reopenedAt, check_off }) => ({
    ...annotation, image, done, reopenedAt,
    checkOff: done ? check_off : null,
    previousCheckOff: !done && reopenedAt ? check_off : null,
  }));
};

const ordered = <T extends object>(value: T, keys: string[]) =>
  Object.fromEntries(
    [...keys.filter((k) => k in value), ...Object.keys(value).filter((k) => !keys.includes(k))].map(
      (k) => [k, value[k as keyof T]]
    )
  ) as T;
const exportKeys = ["format", "version", "exportedAt", "project", "batch"];
const projectKeys = ["id", "name", "pr", "branch", "deploy", "commit", "previewUrl", "origins", "breakpoints"];
const batchKeys = ["id", "projectId", "title", "annotations"];
const commentKeys = ["id", "comment", "priority", "repeatAsk", "capture", "targets", "video", "marks", "screenshot"];
const tidy = <T extends { project: object; batch: object }>(file: T) =>
  ordered({ ...file, project: ordered(file.project, projectKeys), batch: ordered(file.batch, batchKeys) }, exportKeys);

// Copy carries each screenshot in full; the preview shows its type and size in place of the data.
export type ScreenshotInfo = { type: string; bytes: number };
// Base64 expands this to at most about 16 MB before adding the round metadata.
const clipboardImageBudget = 12_000_000;
const loadRound = async <S>(id: string, images: boolean, shot: (type: string, image: Buffer | number) => S, comment?: string) => {
  const db = database();
  const [row] = await db`SELECT export - 'retryRoot' AS export, project, ref, session, number FROM qa_rounds WHERE id=${id}`;
  if (!row) return null;
  const commentId = comment && isCommentId(comment.toLowerCase()) ? comment : null;
  // The prompt uses the displayed number, even for migrated rounds or after a comment was deleted.
  const offset = comment && !images
    ? db`(SELECT count(*)::int FROM qa_comments earlier WHERE earlier.round_id=c.round_id AND earlier.position<c.position)`
    : db`0`;
  // Measure in the same statement that selects the images so concurrent uploads cannot exceed the copy budget.
  const tooLarge = images && !comment
    ? db`(SELECT coalesce(sum(octet_length(image)),0) > ${clipboardImageBudget} FROM qa_screenshots WHERE round_id=${id})`
    : db`false`;
  const items = await db`WITH budget AS MATERIALIZED (SELECT ${tooLarge} AS images_omitted)
    SELECT c.annotation - 'screenshot' AS annotation, s.content_type, ${offset} AS comment_offset,
    budget.images_omitted,
    ${images ? db`CASE WHEN NOT budget.images_omitted THEN s.image END` : db`octet_length(s.image)`} AS image
    FROM qa_comments c LEFT JOIN qa_screenshots s ON s.round_id=c.round_id AND s.comment_id=c.id
    CROSS JOIN budget
    WHERE c.round_id=${id} ${comment ? db`AND c.id=${commentId}` : db``}
    ORDER BY c.position`;
  const metadata = row.export as FeedbackFile;
  const annotations = items.map((r) =>
    ordered({ ...(r.annotation as Annotation), screenshot: r.image === null ? null : shot(r.content_type, r.image) }, commentKeys)
  );
  return {
    id,
    project: row.project as string,
    ref: row.ref as string,
    session: row.session as string,
    number: row.number as number,
    commentOffset: Number(items[0]?.comment_offset ?? 0),
    imagesOmitted: items[0]?.images_omitted === true,
    feedback: tidy({ ...metadata, batch: { ...metadata.batch, annotations } }),
  };
};
export const roundExport = (id: string, comment?: string) =>
  loadRound(id, true, (type, image) => "data:" + type + ";base64," + Buffer.from(image as Buffer).toString("base64"), comment);
export const roundPreview = (id: string, comment?: string) =>
  loadRound(id, false, (type, bytes): ScreenshotInfo => ({ type, bytes: Number(bytes) }), comment);

type PreviousCheckOff = {
  round: number;
  commentId: string;
  commentText: string;
  match: "same-comment" | "same-target" | "related-text";
  reopened: boolean;
  checkOff: CheckOff;
};

export const previousCheckOffs = async (
  { id, project, session, number, feedback }: NonNullable<Awaited<ReturnType<typeof roundPreview>>>,
) => {
  const { annotations } = feedback.batch;
  const checks: Record<string, PreviousCheckOff[]> = {};
  if (!annotations.length) return checks;
  const repeatIds = annotations.filter((item) => item.repeatAsk ||
    /\b(?:repeat|still|again|regression|regressed|has disappeared|used to|came back)\b/i.test(item.comment))
    .map((item) => item.id);
  const db = database();
  const repeats = repeatIds.length ? db`selected.id IN ${db(repeatIds)}` : db`false`;
  const rows = await db<{
    selected_id: string; round: number; id: string; text: string;
    match: PreviousCheckOff["match"]; reopened: boolean; check_off: CheckOff;
  }[]>`
    SELECT selected.id AS selected_id, earlier.*
    FROM qa_comments selected CROSS JOIN LATERAL (
      SELECT r.number AS round, c.id, c.annotation->>'comment' AS text, c.check_off,
        CASE WHEN same_comment THEN 'same-comment' WHEN same_selector THEN 'same-target' ELSE 'related-text' END AS match,
        c.done_at IS NULL AS reopened
      FROM qa_rounds r JOIN qa_comments c ON c.round_id=r.id
      CROSS JOIN LATERAL (
        SELECT c.id=selected.id AS same_comment,
          c.annotation#>>'{capture,path}'=selected.annotation#>>'{capture,path}' AS same_page,
          nullif(c.annotation#>>'{capture,selector}', '')=selected.annotation#>>'{capture,selector}' AS same_selector,
          c.annotation->>'comment'=selected.annotation->>'comment' AS same_text,
          (SELECT count(*) FROM (
            SELECT unnest(tsvector_to_array(to_tsvector('english', c.annotation->>'comment')))
            INTERSECT
            SELECT unnest(tsvector_to_array(to_tsvector('english', selected.annotation->>'comment')))
          ) words) AS shared_words
      ) comparison
      WHERE r.project=${project} AND r.session=${session} AND r.number<=${number} AND c.check_off IS NOT NULL
        AND (
          (r.id=${id} AND same_comment AND c.done_at IS NULL AND c.reopened_at IS NOT NULL)
          OR (r.number<${number} AND (
            (same_comment AND (c.done_at IS NOT NULL OR c.reopened_at IS NOT NULL))
            OR (c.done_at IS NOT NULL AND same_page
              AND ((same_selector AND same_text) OR (${repeats} AND (same_selector OR shared_words >= 2))))
          ))
        )
      ORDER BY same_comment DESC, same_text DESC NULLS LAST, same_selector DESC NULLS LAST,
        shared_words DESC, r.number DESC, c.position
      LIMIT 3
    ) earlier
    WHERE selected.round_id=${id} AND selected.id IN ${db(annotations.map((item) => item.id))}`;
  for (const row of rows) {
    (checks[row.selected_id] ??= []).push({
      round: row.round, commentId: row.id, commentText: row.text,
      match: row.match, reopened: row.reopened, checkOff: row.check_off,
    });
  }
  return checks;
};

/** The prompt that hands a round to a coding agent. `origin` is where this dashboard is served. */
export const handoffPrompt = async (
  saved: NonNullable<Awaited<ReturnType<typeof roundPreview>>>,
  origin: string,
) => {
  const { id, project, feedback, commentOffset } = saved;
  const images = feedback.batch.annotations.some((item) => item.screenshot);
  const [pass, checks] = await Promise.all([images ? issueImagePass(id) : "", previousCheckOffs(saved)]);
  return roundPrompt(feedback, {
    brief: projectBrief(project),
    imageLink: (comment) => `${origin}/dashboard/image/${id}/${comment}?pass=${pass}`,
    commentOffset,
    round: isRoundId(id) ? id : undefined,
    previousCheckOffs: Object.keys(checks).length ? checks : undefined,
  });
};
export const refreshReview = async (project: string, ref: string) => {
  const pr = await githubDetails(project, ref);
  if (pr)
    await database()`UPDATE qa_reviews SET title=${pr.title},merged_at=${pr.merged},author=coalesce(${pr.author},author)
      WHERE project=${project} AND ref=${ref}`;
};
// Attach a session's unlinked rounds to the pull request their branch has since opened.
export const linkBranch = async (project: string, session: string, branch: string) => {
  const pr = await pullForBranch(project, branch);
  if (!pr) return;
  await database().begin(async (tx) => {
    // A recycled branch can still point to an older, closed PR. Only legacy rounds without a commit can use that match.
    const rounds = await tx`SELECT id FROM qa_rounds WHERE project=${project} AND session=${session} AND ref='none'
      AND export->'project'->>'branch'=${branch} AND (${pr.open} OR export->'project'->>'commit' IS NULL)
      ORDER BY id FOR UPDATE`;
    if (!rounds.length) return;
    await tx`INSERT INTO qa_reviews(project,ref,title,merged_at,author) VALUES (${project},${pr.ref},${pr.title},${pr.merged},${pr.author})
      ON CONFLICT(project,ref) DO UPDATE SET title=excluded.title,merged_at=excluded.merged_at,author=coalesce(excluded.author,qa_reviews.author)`;
    await tx`UPDATE qa_rounds SET ref=${pr.ref} WHERE id IN ${tx(rounds.map((round) => round.id))}`;
    await tx`DELETE FROM qa_reviews p WHERE p.project=${project} AND p.ref='none'
      AND NOT EXISTS (SELECT 1 FROM qa_rounds r WHERE r.project=p.project AND r.ref=p.ref)`;
  });
};

export type Removal =
  | { kind: "round"; project: string; session: string; id: string }
  | { kind: "session"; project: string; session: string }
  | { kind: "project"; project: string };

export const removeFromDashboard = async (target: Removal) =>
  database().begin(async (tx) => {
    const { project, kind } = target;
    if (!project || !["round", "session", "project"].includes(kind))
      throw new Error("Invalid deletion target.");
    if ((target.kind !== "project" && !target.session) || (target.kind === "round" && !target.id))
      throw new Error("Missing deletion target.");
    await tx`SELECT id FROM qa_projects WHERE id=${project} FOR UPDATE`;
    const scope =
      target.kind === "project"
        ? tx`TRUE`
        : target.kind === "session"
          ? tx`session=${target.session}`
          : tx`session=${target.session} AND id=${target.id}`;
    const rounds = tx`SELECT id FROM qa_rounds WHERE project=${project} AND ${scope}`;
    // Lock rounds before their children, as check-offs and image writes do.
    await tx`${rounds} ORDER BY id FOR UPDATE`;
    await tx`DELETE FROM qa_screenshots WHERE round_id IN (${rounds})`;
    await tx`DELETE FROM qa_comments WHERE round_id IN (${rounds})`;
    await tx`DELETE FROM qa_rounds WHERE id IN (${rounds})`;
    await tx`DELETE FROM qa_reviews p WHERE p.project=${project}
      AND NOT EXISTS (SELECT 1 FROM qa_rounds r WHERE r.project=p.project AND r.ref=p.ref)`;
    if (kind === "project") await tx`DELETE FROM qa_projects WHERE id=${project}`;
  });
