import { database } from "./database";
import type { Annotation, FeedbackFile } from "../widget/model";

export type Priority = Annotation["priority"];

const ticketIn = (text: string | null | undefined, pattern: RegExp) =>
  text?.match(pattern)?.[1].toUpperCase();
// Keep in step with the backfill in scripts/dashboard.sql.
export const sessionKey = (branch?: string, pr?: string, prTitle?: string | null) =>
  ticketIn(branch, /(?:^|\/)([a-z]{2,5}-\d+)(?=$|[-_/])/i) ??
  ticketIn(prTitle, /\b([A-Z]{2,5}-\d+)\b/) ??
  pr ??
  (branch ? branch.replace(/[^\w.-]+/g, "-") : "none");

export type Round = {
  id: string;
  number: number;
  project: string;
  ref: string;
  session: string;
  branch: string | null;
  created: string;
  handed: boolean;
  reviewer: string | null;
  title: string;
  count: number;
  pr_title: string | null;
  merged: string | null;
  open: { priority: Priority; comment: string }[];
};
export const listProjects = () =>
  database()<{ id: string }[]>`SELECT id FROM qa_projects ORDER BY id`;
export const listRounds = (project?: string) => database()<Round[]>`
  SELECT r.id,r.number,r.project,r.ref,r.session,r.export->'project'->>'branch' AS branch,r.created_at::text AS created,r.handed_at IS NOT NULL AS handed,
    coalesce(r.reviewer_name,r.reviewer_email) AS reviewer,r.export->'batch'->>'title' AS title,
    (SELECT count(*)::int FROM qa_comments c WHERE c.round_id=r.id) AS count,
    p.title AS pr_title,p.merged_at::text AS merged,
    CASE WHEN r.handed_at IS NULL THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('priority',c.annotation->'priority',
      'comment',left(c.annotation->>'comment',240)) ORDER BY c.position),'[]') FROM qa_comments c WHERE c.round_id=r.id)
      ELSE '[]' END AS open FROM qa_rounds r JOIN qa_reviews p USING(project,ref)
    WHERE (${project ?? null}::text IS NULL OR r.project=${
  project ?? null
}) ORDER BY r.created_at DESC,r.number DESC`;
export type ReviewComment = Annotation & { image: boolean };
export const roundComments = async (id: string): Promise<ReviewComment[]> => {
  const rows = await database()`
    SELECT c.annotation, s.comment_id IS NOT NULL AS image
    FROM qa_comments c LEFT JOIN qa_screenshots s ON s.round_id=c.round_id AND s.comment_id=c.id
    WHERE c.round_id=${id} ORDER BY c.position`;
  return rows.map(({ annotation, image }) => ({ ...annotation, image }));
};

const ordered = <T extends object>(value: T, keys: string[]) =>
  Object.fromEntries(
    [...keys.filter((k) => k in value), ...Object.keys(value).filter((k) => !keys.includes(k))].map(
      (k) => [k, value[k as keyof T]]
    )
  ) as T;
const exportKeys = ["format", "version", "exportedAt", "project", "batch"];
const projectKeys = ["id", "name", "pr", "branch", "previewUrl", "origins", "breakpoints"];
const batchKeys = ["id", "projectId", "title", "annotations"];
const commentKeys = ["id", "comment", "priority", "repeatAsk", "capture", "targets", "video", "marks", "screenshot"];
const tidy = <T extends { project: object; batch: object }>(file: T) =>
  ordered({ ...file, project: ordered(file.project, projectKeys), batch: ordered(file.batch, batchKeys) }, exportKeys);

// Copy carries each screenshot in full; the preview shows its type and size in place of the data.
export type ScreenshotInfo = { type: string; bytes: number };
const loadRound = async <S>(id: string, images: boolean, shot: (type: string, image: Buffer | number) => S) => {
  const db = database();
  const [row] = await db`SELECT export, project, ref, session, number FROM qa_rounds WHERE id=${id}`;
  if (!row) return null;
  const items = await db`SELECT c.annotation, s.content_type,
    ${images ? db`s.image` : db`octet_length(s.image)`} AS image
    FROM qa_comments c LEFT JOIN qa_screenshots s ON s.round_id=c.round_id AND s.comment_id=c.id
    WHERE c.round_id=${id} ORDER BY c.position`;
  const metadata = row.export as FeedbackFile & { prompt: string };
  const annotations = items.map((r) =>
    ordered({ ...(r.annotation as Annotation), screenshot: r.image === null ? null : shot(r.content_type, r.image) }, commentKeys)
  );
  return {
    project: row.project as string,
    ref: row.ref as string,
    session: row.session as string,
    number: row.number as number,
    feedback: tidy({ ...metadata, batch: { ...metadata.batch, annotations } }),
  };
};
export const roundExport = (id: string) =>
  loadRound(id, true, (type, image) => "data:" + type + ";base64," + Buffer.from(image as Buffer).toString("base64"));
export const roundPreview = (id: string) =>
  loadRound(id, false, (type, bytes): ScreenshotInfo => ({ type, bytes: Number(bytes) }));
export const isRepository = (project: string) =>
  /^[a-z0-9][a-z0-9-]*\/(?!\.{1,2}$)[a-z0-9._-]+$/i.test(project);
const github = async (path: string) => {
  try {
    const response = await fetch(`https://api.github.com/repos/${path}`, {
      headers: { Authorization: `Bearer ${process.env.QA_GITHUB_TOKEN}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
};
const pullDetails = (pr: { number?: unknown; title?: unknown; merged_at?: unknown } | null) =>
  pr && typeof pr.title === "string" && pr.title.trim()
    ? { ref: String(pr.number), title: pr.title, merged: (pr.merged_at as string | null) ?? null }
    : null;
export const githubDetails = async (project: string, ref: string) => {
  if (!process.env.QA_GITHUB_TOKEN || !isRepository(project) || !/^\d+$/.test(ref)) return null;
  const pr = pullDetails(await github(`${project}/pulls/${ref}`));
  return pr && { title: pr.title, merged: pr.merged };
};
// The newest pull request opened from a branch, for rounds sent without a PR number.
export const pullForBranch = async (project: string, branch: string) => {
  if (!process.env.QA_GITHUB_TOKEN || !isRepository(project)) return null;
  const head = encodeURIComponent(`${project.split("/")[0]}:${branch}`);
  const pulls = await github(`${project}/pulls?state=all&per_page=1&head=${head}`);
  return Array.isArray(pulls) ? pullDetails(pulls[0] ?? null) : null;
};
export const refreshReview = async (project: string, ref: string) => {
  const pr = await githubDetails(project, ref);
  if (pr)
    await database()`UPDATE qa_reviews SET title=${pr.title},merged_at=${pr.merged} WHERE project=${project} AND ref=${ref}`;
};
// Attach a session's unlinked rounds to the pull request their branch has since opened.
export const linkBranch = async (project: string, session: string, branch: string) => {
  const pr = await pullForBranch(project, branch);
  if (!pr) return;
  await database().begin(async (tx) => {
    await tx`INSERT INTO qa_reviews(project,ref,title,merged_at) VALUES (${project},${pr.ref},${pr.title},${pr.merged})
      ON CONFLICT(project,ref) DO UPDATE SET title=excluded.title,merged_at=excluded.merged_at`;
    await tx`UPDATE qa_rounds SET ref=${pr.ref} WHERE project=${project} AND session=${session} AND ref='none'
      AND export->'project'->>'branch'=${branch}`;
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
    await tx`DELETE FROM qa_screenshots WHERE round_id IN (${rounds})`;
    await tx`DELETE FROM qa_comments WHERE round_id IN (${rounds})`;
    await tx`DELETE FROM qa_rounds WHERE id IN (${rounds})`;
    await tx`DELETE FROM qa_reviews p WHERE p.project=${project}
      AND NOT EXISTS (SELECT 1 FROM qa_rounds r WHERE r.project=p.project AND r.ref=p.ref)`;
    if (kind === "project") await tx`DELETE FROM qa_projects WHERE id=${project}`;
  });
