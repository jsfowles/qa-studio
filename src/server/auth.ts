import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTVerifyGetKey } from "jose";
import type { User } from "../shared/model.js";
import type { Settings } from "./config.js";

const googleKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs")
);
const vercelIssuer = "https://vercel.com";
const vercelKeys = createRemoteJWKSet(new URL("/.well-known/jwks", vercelIssuer));
const issuer = "qa-studio";
const audience = "qa-studio-api";
export async function verifyGoogle(
  credential: string,
  cfg: Settings
): Promise<User> {
  const { payload } = await jwtVerify(credential, googleKeys, {
    audience: cfg.googleClientId,
    issuer: ["accounts.google.com", "https://accounts.google.com"],
    algorithms: ["RS256"],
  });
  if (
    payload.email_verified !== true ||
    payload.hd !== cfg.googleDomain ||
    typeof payload.email !== "string" ||
    !payload.sub ||
    !payload.exp
  )
    throw new Error("A verified company Google account is required.");
  const email = payload.email.toLowerCase();
  if (!email.endsWith(`@${cfg.googleDomain}`))
    throw new Error("Company email required.");
  return {
    id: `google:${payload.sub}`,
    email,
    name: typeof payload.name === "string" ? payload.name.slice(0, 160) : email,
    role: cfg.reviewers.has(email) ? "reviewer" : "author",
  };
}

export type VercelAuth = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  domain: string;
  reviewers: ReadonlySet<string>;
};

export function startVercelAuth(opts: Pick<VercelAuth, "clientId" | "redirectUri">) {
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL("/oauth/authorize", vercelIssuer);
  url.search = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return { url: url.href, state, nonce, verifier };
}

export async function verifyVercel(
  code: string,
  flow: { nonce: string; verifier: string },
  opts: VercelAuth,
  deps: { fetch?: typeof fetch; jwks?: JWTVerifyGetKey } = {},
): Promise<User> {
  if (!code || !flow.nonce || !flow.verifier)
    throw new Error("Vercel sign-in is incomplete.");

  const request = deps.fetch ?? fetch;
  const signal = AbortSignal.timeout(8000);
  const tokens = await request("https://api.vercel.com/login/oauth/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      redirect_uri: opts.redirectUri,
      code,
      code_verifier: flow.verifier,
    }),
    redirect: "error",
    signal,
  });
  if (!tokens.ok) throw new Error("Vercel sign-in failed.");
  const result: { id_token?: unknown; access_token?: unknown } = await tokens.json();
  if (typeof result?.id_token !== "string" || !result.id_token ||
      typeof result.access_token !== "string" || !result.access_token)
    throw new Error("Vercel sign-in is incomplete.");
  const { payload } = await jwtVerify(result.id_token, deps.jwks ?? vercelKeys, {
    issuer: vercelIssuer,
    audience: opts.clientId,
    algorithms: ["RS256"],
    requiredClaims: ["sub", "exp", "nonce"],
  });
  if (!payload.sub || payload.nonce !== flow.nonce)
    throw new Error("Vercel sign-in is invalid.");

  const userInfo = await request("https://api.vercel.com/login/oauth/userinfo", {
    method: "POST",
    headers: { Authorization: `Bearer ${result.access_token}` },
    redirect: "error",
    signal,
  });
  if (!userInfo.ok) throw new Error("Vercel account details are unavailable.");
  const profile: {
    sub?: unknown; email?: unknown; email_verified?: unknown; name?: unknown;
  } = await userInfo.json();
  if (profile?.sub !== payload.sub || profile.email_verified !== true ||
      typeof profile.email !== "string")
    throw new Error("A verified Vercel email is required.");

  const email = profile.email.toLowerCase();
  const at = email.indexOf("@");
  const domain = email.slice(at + 1);
  if (at < 1 || !domain || domain.includes("@") ||
      (opts.domain && domain !== opts.domain.toLowerCase()))
    throw new Error("Company email required.");
  const name = typeof profile.name === "string" ? profile.name.trim().slice(0, 160) : "";
  return {
    id: `vercel:${payload.sub}`,
    email,
    name: name || email,
    role: opts.reviewers.has(email) ? "reviewer" : "author",
  };
}

export async function issueToken(user: User, cfg: Settings) {
  return new SignJWT({
    name: user.name,
    email: user.email,
    role: user.role,
    local: cfg.local,
    protected: cfg.protectedMode,
    ...(user.scope ? { scope: user.scope } : {}),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(user.scope ? "1h" : "8h")
    .sign(new TextEncoder().encode(cfg.secret));
}
export async function readToken(token: string, cfg: Settings): Promise<User> {
  const { payload } = await jwtVerify(
    token,
    new TextEncoder().encode(cfg.secret),
    { issuer, audience, algorithms: ["HS256"] }
  );
  if (
    !payload.sub ||
    typeof payload.name !== "string" ||
    typeof payload.email !== "string" ||
    !["author", "reviewer"].includes(String(payload.role)) ||
    !payload.exp
  )
    throw new Error("Invalid session.");
  if (payload.local === true && !cfg.local)
    throw new Error("Local sessions are disabled.");
  if (payload.protected === true && !cfg.protectedMode)
    throw new Error("Protected workspace sessions are disabled.");
  const email = payload.email;
  let scope: User["scope"];
  if (payload.scope !== undefined) {
    const raw = payload.scope as Record<string, unknown>;
    if (
      !raw ||
      typeof raw.projectId !== "string" ||
      typeof raw.origin !== "string" ||
      !cfg.projects.some(
        (p) =>
          p.id === raw.projectId && p.origins.includes(raw.origin as string)
      )
    )
      throw new Error("Invalid preview scope.");
    scope = { projectId: raw.projectId, origin: raw.origin };
  }
  return {
    id: payload.sub,
    name: payload.name,
    email,
    role: scope
      ? "author"
      : cfg.protectedMode && payload.protected === true
      ? "reviewer"
      : cfg.local && payload.local === true
      ? (payload.role as User["role"])
      : cfg.reviewers.has(email)
      ? "reviewer"
      : "author",
    ...(scope ? { scope } : {}),
  };
}
export function workerTokenMatches(value: string, expected: string) {
  if (expected.length < 32) return false;
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(value), hash(expected));
}
