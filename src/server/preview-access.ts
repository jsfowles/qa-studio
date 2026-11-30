import { createHash, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { getAuthConfig } from "../app/auth";
import { database } from "./database";
import { isProjectPreview } from "./projects";

export type Reviewer = { name: string | null; email: string | null };
export type Grant = { token: string; expires: number };

const issuer = "qa-studio";
const audience = "qa-studio-widget";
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
  const code = randomBytes(32).toString("base64url");
  await database().begin(async (sql) => {
    await sql`DELETE FROM qa_widget_codes WHERE valid_until <= now()`;
    await sql`INSERT INTO qa_widget_codes (digest, project, origin, challenge, session_exp, reviewer_name, reviewer_email)
        VALUES (${hash(code)}, ${project}, ${origin}, ${challenge}, ${reviewer.expires}, ${reviewer.name}, ${reviewer.email})`;
  });
  return code;
};

/** Redeems a code once. The grant lasts as long as the reviewer's sign-in. */
export const exchangeCode = async (project: string, origin: string, code: string, verifier: string): Promise<Grant | null> => {
  const config = getAuthConfig();
  if (!config || !isProjectPreview(project, origin)) return null;
  const [row] = await database()`DELETE FROM qa_widget_codes WHERE digest = ${hash(code)}
    AND project = ${project} AND origin = ${origin} AND challenge = ${hash(verifier)}
    AND valid_until > now() AND session_exp > extract(epoch from now()) RETURNING session_exp, reviewer_name, reviewer_email`;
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

/** Response headers that let a project's preview call QA Studio from the browser. */
export const previewHeaders = (origin: string) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Cache-Control": "no-store",
  Vary: "Origin",
});
