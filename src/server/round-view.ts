import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { exactRoundPath } from "@/app/dashboard/format";
import { breakpointSchema, defaultBreakpoints, validBreakpointRanges } from "@/widget/model";
import type { NoteDrawing, RoundNote, ViewedRound } from "@/widget/round-view";
import { getAuthConfig } from "./auth";
import { database } from "./database";
import { isProjectPreview } from "./projects";

const audience = "qa-studio-round-view";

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

const handoffAudience = "qa-studio-round-handoff";
const now = () => Math.floor(Date.now() / 1000);

const sign = async (
  round: string, origin: string, audience: string, expires: number, extra: Record<string, string | number> = {},
) => {
  const config = getAuthConfig();
  if (!config) return null;
  return new SignJWT({ origin, ...extra })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("qa-studio")
    .setAudience(audience)
    .setSubject(round)
    .setExpirationTime(expires)
    .sign(config.secret);
};

export const issueRoundHandoff = (round: string, origin: string, challenge: string, sessionExpires: number) =>
  sign(round, origin, handoffAudience, Math.min(sessionExpires, now() + 120), { challenge, sessionExpires });

const verify = async (request: Request, round: string, token: string, audience: string) => {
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
  const result = await verify(request, round, code, handoffAudience);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  if (!result || result.payload.challenge !== challenge || typeof result.payload.sessionExpires !== "number") return null;
  const expires = Math.min(result.payload.sessionExpires, now() + 3600);
  const token = await sign(round, result.origin, audience, expires);
  return token ? { token, expires } : null;
};

export const roundViewRequest = async (request: Request, round: string) => {
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? "";
  return Boolean(await verify(request, round, token, audience));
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

export const viewScreenshot = async (round: string, note: string) => {
  const [row] = await database()<{ content_type: string; image: Buffer }[]>`
    SELECT content_type, image FROM qa_screenshots WHERE round_id=${round} AND comment_id=${note}`;
  return row;
};
