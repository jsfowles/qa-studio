import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { exactRoundPath } from "@/app/dashboard/format";
import { breakpointSchema, defaultBreakpoints, validBreakpointRanges } from "@/widget/model";
import type { NoteDrawing, RoundNote, ViewedRound } from "@/widget/round-view";
import { getAuthConfig } from "./auth";
import { database } from "./database";
import { isProjectPreview } from "./projects";
import { storeCode, takeCode, type Reviewer } from "./preview-access";

const audience = "qa-studio-round-view-approved";
type SignedInReviewer = Reviewer & { expires: number };

export const roundViewDestination = (project: string, saved: string | null) => {
  const url = URL.parse(saved ?? "");
  if (!url || url.username || url.password) return null;
  if (isProjectPreview(project, url.origin)) return url;

  // Integration fixtures can use a single loopback preview in local development.
  if (
    process.env.NODE_ENV === "development" &&
    url.origin === process.env.QA_LOCAL_PREVIEW_ORIGIN &&
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  ) return url;
  return null;
};

const now = () => Math.floor(Date.now() / 1000);

const sign = async (round: string, origin: string, expires: number) => {
  const config = getAuthConfig();
  if (!config) return null;
  return new SignJWT({ origin })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("qa-studio")
    .setAudience(audience)
    .setSubject(round)
    .setExpirationTime(expires)
    .sign(config.secret);
};

export const startRoundLaunch = (round: string, origin: string, launch: string, reviewer: SignedInReviewer) =>
  storeCode(`launch:${round}`, origin, launch, reviewer);

export const finishRoundLaunch = async (
  round: string, origin: string, launch: string, secret: string, challenge: string, reviewer: SignedInReviewer,
) => {
  if (!(await takeCode(`launch:${round}`, origin, launch, secret, reviewer))) return null;
  return storeCode(`view:${round}`, origin, challenge, reviewer);
};

const verify = async (request: Request, round: string, token: string) => {
  const origin = request.headers.get("origin");
  const config = getAuthConfig();
  if (!origin || !config || !token) return null;
  try {
    const { payload } = await jwtVerify(token, config.secret, {
      issuer: "qa-studio",
      audience,
      subject: round,
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    });
    return payload.origin === origin ? { origin, payload } : null;
  } catch {
    return null;
  }
};

export const exchangeRoundHandoff = async (request: Request, round: string, code: string, verifier: string) => {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const row = await takeCode(`view:${round}`, origin, challenge, code);
  if (!row) return null;
  const expires = Math.min(Number(row.session_exp), now() + 3600);
  const token = await sign(round, origin, expires);
  return token ? { token, expires } : null;
};

export const roundViewRequest = async (request: Request, round: string) => {
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? "";
  return Boolean(await verify(request, round, token));
};

export const roundDestination = async (id: string) => {
  const [round] = await database()<{ project: string; session: string; preview: string | null }[]>`
    SELECT project, session, export->'project'->>'previewUrl' AS preview FROM qa_rounds WHERE id=${id}`;
  return round && { url: roundViewDestination(round.project, round.preview), dashboard: exactRoundPath({ ...round, id }) };
};

export const viewRound = async (id: string): Promise<ViewedRound | null> => {
  const sql = database();
  const [round] = await sql<{ project: string; session: string; number: number; breakpoints: unknown }[]>`
    SELECT project, session, number, export->'project'->'breakpoints' AS breakpoints
    FROM qa_rounds WHERE id=${id}`;
  if (!round) return null;
  const rows = await sql<RoundNote[]>`
    SELECT c.id, c.annotation->>'comment' AS comment, c.annotation->>'priority' AS priority,
      c.annotation->'targets' AS targets, c.annotation->>'video' AS video,
      (c.annotation->'capture') - ARRAY['element','text','classes'] AS capture,
      c.done_at IS NOT NULL AS done, s.comment_id IS NOT NULL AS image,
      coalesce(jsonb_array_length(c.annotation->'marks') > 0, false) AS drawing
    FROM qa_comments c LEFT JOIN qa_screenshots s ON s.round_id=c.round_id AND s.comment_id=c.id
    WHERE c.round_id=${id} ORDER BY c.position`;
  const saved = breakpointSchema.array().safeParse(round.breakpoints);
  const breakpoints = saved.success && validBreakpointRanges(saved.data) ? saved.data : defaultBreakpoints;
  return { number: round.number, dashboard: exactRoundPath({ ...round, id }), breakpoints, notes: rows };
};

export const viewDrawing = async (round: string, note: string) => {
  const [row] = await database()<{ marks: NoteDrawing | null }[]>`
    SELECT annotation->'marks' AS marks FROM qa_comments WHERE round_id=${round} AND id=${note}`;
  return row ? row.marks ?? [] : null;
};
