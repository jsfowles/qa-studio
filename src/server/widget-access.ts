import { createHash, randomBytes } from "node:crypto";
import { database } from "./database";
import { SignJWT, jwtVerify } from "jose";
import { getAuthConfig, sessionUser, type AuthScope } from "../app/auth";

export const validWidgetSource = (project: string, origin: string) => {
  const url = URL.parse(origin);
  return project.trim().length > 0 && project.length <= 80 &&
    url?.protocol === "https:" && url.origin === origin;
};

const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
export const challengePattern = /^[A-Za-z0-9_-]{43}$/;

export const issueCode = async (project: string, origin: string, challenge: string, expires: number, reviewer: { name:string|null; email:string|null }) => {
  const code = randomBytes(32).toString("base64url");
  await database().begin(async (sql) => {
    await sql`DELETE FROM qa_widget_codes WHERE valid_until <= now()`;
    await sql`INSERT INTO qa_widget_codes (digest, project, origin, challenge, session_exp,reviewer_name,reviewer_email)
        VALUES (${hash(code)}, ${project}, ${origin}, ${challenge}, ${expires},${reviewer.name},${reviewer.email})`;
  });
  return code;
};

export const issueSessionCode = async (scope: AuthScope, project: string, origin: string, challenge: unknown) => {
  if (!validWidgetSource(project, origin) || typeof challenge !== "string" || !challengePattern.test(challenge)) {
    return new Response(null, { status: 400 });
  }
  const user = await sessionUser(scope);
  if (!user) return new Response(null, { status: 401 });
  if (scope === "dashboard") {
    const submission = getAuthConfig("submission");
    if (!submission || getAuthConfig("dashboard")?.domain !== submission.domain ||
        !user.email?.endsWith(`@${submission.domain}`)) return new Response(null, { status: 401 });
  }
  const code = await issueCode(project, origin, challenge, user.expires, user);
  return Response.json({ code }, { headers: { "Cache-Control": "no-store" } });
};

export const exchangeCode = async (project: string, origin: string, code: string, verifier: string) => {
  const config = getAuthConfig("submission");
  if (!config) return null;
  const [row] = await database()`DELETE FROM qa_widget_codes WHERE digest = ${hash(code)}
    AND project = ${project} AND origin = ${origin} AND challenge = ${hash(verifier)}
    AND valid_until > now() AND session_exp > extract(epoch from now()) RETURNING session_exp,reviewer_name,reviewer_email`;
  if (!row) return null;
  const expires = Number(row.session_exp);
  const token = await new SignJWT({ project, origin, name:row.reviewer_name, email:row.reviewer_email }).setProtectedHeader({ alg: "HS256" })
    .setIssuer("qa-studio").setAudience("qa-studio-widget").setIssuedAt().setExpirationTime(expires).sign(config.secret);
  return { token, expires };
};

export const verifyAccess = async (request: Request, project: string, origin: string) => {
  const config = getAuthConfig("submission");
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!config || !token || !validWidgetSource(project, origin)) return null;
  try {
    const { payload } = await jwtVerify(token, config.secret, { issuer: "qa-studio", audience: "qa-studio-widget", algorithms: ["HS256"], requiredClaims: ["exp"] });
    return payload.project === project && payload.origin === origin ? { expires:payload.exp, name:typeof payload.name === "string" ? payload.name : null,email:typeof payload.email === "string" ? payload.email : null } : null;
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
