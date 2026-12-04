import { createHash, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { getAuthConfig } from "./auth";
import { database } from "./database";
import { isProjectPreview } from "./projects";

export type Reviewer = { name: string | null; email: string | null };
export type Grant = { token: string; expires: number };

const issuer = "qa-studio";
const audience = "qa-studio-widget-approved";
const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
const codeShape = /^[A-Za-z0-9_-]{43}$/;

/** Codes, challenges and verifiers are all 32 random bytes or a SHA-256, base64url encoded. */
export const isCode = (value: unknown): value is string => typeof value === "string" && codeShape.test(value);

/**
 * A one-time code for a signed-in reviewer, which only the preview that made the challenge can redeem.
 * Null when the preview does not belong to the project.
 */
export const issueCode = async (
  reviewer: Reviewer & { expires: number },
  project: string,
  origin: string,
  challenge: string,
) => {
  if (!isProjectPreview(project, origin)) return null;
  return storeCode(`submit:${project}`, origin, challenge, reviewer);
};

// The existing project column holds namespaced scopes for submission and saved-round codes.
export const storeCode = async (scope: string, origin: string, challenge: string, reviewer: Reviewer & { expires: number }) => {
  const code = randomBytes(32).toString("base64url");
  await database().begin(async (sql) => {
    await sql`DELETE FROM qa_widget_codes WHERE valid_until <= now()`;
    await sql`INSERT INTO qa_widget_codes (digest, project, origin, challenge, session_exp, reviewer_name, reviewer_email)
        VALUES (${hash(code)}, ${scope}, ${origin}, ${challenge}, ${reviewer.expires}, ${reviewer.name}, ${reviewer.email})`;
  });
  return code;
};

export const takeCode = async (scope: string, origin: string, challenge: string, code: string, reviewer?: Reviewer & { expires: number }) => {
  const db = database();
  const [row] = await db`DELETE FROM qa_widget_codes WHERE digest = ${hash(code)}
    AND project = ${scope} AND origin = ${origin} AND challenge = ${challenge}
    AND valid_until > now() AND session_exp > extract(epoch from now())
    ${reviewer ? db`AND session_exp = ${reviewer.expires} AND reviewer_email IS NOT DISTINCT FROM ${reviewer.email}` : db``}
    RETURNING session_exp, reviewer_name, reviewer_email`;
  return row;
};

/** Redeems a code once. The grant lasts as long as the reviewer's sign-in. */
export const exchangeCode = async (project: string, origin: string, code: string, verifier: string): Promise<Grant | null> => {
  const config = getAuthConfig();
  if (!config || !isProjectPreview(project, origin)) return null;
  const row = await takeCode(`submit:${project}`, origin, hash(verifier), code);
  if (!row) return null;
  const expires = Number(row.session_exp);
  const token = await new SignJWT({ project, origin, name: row.reviewer_name, email: row.reviewer_email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(config.secret);
  return { token, expires };
};

/** The reviewer a request's grant names, when the grant is for this project and preview. */
export const verifyGrant = async (request: Request, project: string, origin: string) => {
  const config = getAuthConfig();
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!config || !token || !isProjectPreview(project, origin)) return null;
  try {
    const { payload } = await jwtVerify(token, config.secret, { issuer, audience, algorithms: ["HS256"], requiredClaims: ["exp"] });
    if (payload.project !== project || payload.origin !== origin) return null;
    return {
      expires: payload.exp!,
      name: typeof payload.name === "string" ? payload.name : null,
      email: typeof payload.email === "string" ? payload.email : null,
    };
  } catch {
    return null;
  }
};

/**
 * The project preview a browser request came from, with a way to answer it across origins.
 * Null when the page is not one of the project's previews.
 */
export const previewRequest = (request: Request) => {
  const project = new URL(request.url).searchParams.get("project") || "";
  const origin = request.headers.get("origin") || "";
  if (!isProjectPreview(project, origin)) return null;
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  const reply = (status: number, body?: object) =>
    body ? Response.json(body, { status, headers }) : new Response(null, { status, headers });
  return { project, origin, reply };
};
