import { createHash, randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { SignJWT, jwtVerify } from "jose";
import { getAuthConfig } from "../app/auth";

import { grow130Origin } from "../widget/preview-review";

const projects: Record<string, readonly string[]> = {
  "mangomint/mt-www": [grow130Origin, "https://deploy-preview-1544--mangomint-www.netlify.app"],
};

export const registered = (project: string, origin: string) =>
  Object.hasOwn(projects, project) && projects[project].includes(origin);

const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
export const challengePattern = /^[A-Za-z0-9_-]{43}$/;

export const issueCode = async (project: string, origin: string, challenge: string, expires: number) => {
  const code = randomBytes(32).toString("base64url");
  const sql = neon(process.env.DATABASE_URL!);
  await sql.transaction([
    sql`DELETE FROM qa_widget_codes WHERE valid_until <= now()`,
    sql`INSERT INTO qa_widget_codes (digest, project, origin, challenge, session_exp)
        VALUES (${hash(code)}, ${project}, ${origin}, ${challenge}, ${expires})`,
  ]);
  return code;
};

export const exchangeCode = async (project: string, origin: string, code: string, verifier: string) => {
  const config = getAuthConfig("submission");
  if (!config) return null;
  const sql = neon(process.env.DATABASE_URL!);
  const [row] = await sql`DELETE FROM qa_widget_codes WHERE digest = ${hash(code)}
    AND project = ${project} AND origin = ${origin} AND challenge = ${hash(verifier)}
    AND valid_until > now() AND session_exp > extract(epoch from now()) RETURNING session_exp`;
  if (!row) return null;
  const expires = Number(row.session_exp);
  const token = await new SignJWT({ project, origin }).setProtectedHeader({ alg: "HS256" })
    .setIssuer("qa-studio").setAudience("qa-studio-widget").setIssuedAt().setExpirationTime(expires).sign(config.secret);
  return { token, expires };
};

export const verifyAccess = async (request: Request, project: string, origin: string) => {
  const config = getAuthConfig("submission");
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!config || !token || !registered(project, origin)) return null;
  try {
    const { payload } = await jwtVerify(token, config.secret, { issuer: "qa-studio", audience: "qa-studio-widget", algorithms: ["HS256"], requiredClaims: ["exp"] });
    return payload.project === project && payload.origin === origin ? payload.exp : null;
  } catch {
    return null;
  }
};

export const widgetHeaders = (origin: string) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Cache-Control": "no-store",
  Vary: "Origin",
});
