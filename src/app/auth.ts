import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";

const googleKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs")
);
const issuer = "qa-studio";
const sessionAge = 8 * 60 * 60;
const sessions = {
  dashboard: { name: "qa-studio-dashboard", path: "/dashboard" },
  submission: { name: "qa-studio-submission", path: "/api/qa-submissions" },
} as const;

export type AuthScope = keyof typeof sessions;

export const getAuthConfig = (scope: AuthScope = "dashboard") => {
  const clientId = process.env.QA_GOOGLE_CLIENT_ID?.trim();
  const secret = new TextEncoder().encode(process.env.QA_SESSION_SECRET ?? "");
  const domain = scope === "submission"
    ? "mangomint.com"
    : process.env.QA_GOOGLE_DOMAIN?.trim().toLowerCase();
  if (!clientId || !domain || secret.length < 32) return null;
  return { clientId, domain, secret, session: sessions[scope] };
};

type AuthConfig = NonNullable<ReturnType<typeof getAuthConfig>>;

export const verifyGoogle = async (credential: string, config: AuthConfig) => {
  const { payload } = await jwtVerify(credential, googleKeys, {
    audience: config.clientId,
    issuer: ["accounts.google.com", "https://accounts.google.com"],
    algorithms: ["RS256"],
    requiredClaims: ["sub", "exp"],
  });
  if (
    payload.email_verified !== true ||
    payload.hd !== config.domain ||
    typeof payload.email !== "string" ||
    !payload.email.toLowerCase().endsWith(`@${config.domain}`) ||
    !payload.sub
  ) {
    throw new Error("The Google account is not allowed.");
  }
  return { subject: payload.sub, email: payload.email.toLowerCase(), name: typeof payload.name === "string" ? payload.name : null };
};

export const startSession = async (user: { subject: string; email:string; name:string|null }, config: AuthConfig) => {
  const token = await new SignJWT({ email: user.email, name: user.name })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(issuer)
    .setAudience(config.session.name)
    .setSubject(user.subject)
    .setIssuedAt()
    .setExpirationTime(`${sessionAge}s`)
    .sign(config.secret);

  (await cookies()).set(config.session.name, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: config.session.path,
    maxAge: sessionAge,
  });
};

export const sessionUser = async (scope: AuthScope = "dashboard") => {
  const config = getAuthConfig(scope);
  if (!config) return null;
  const token = (await cookies()).get(config.session.name)?.value;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, config.secret, {
      issuer,
      audience: config.session.name,
      algorithms: ["HS256"],
      requiredClaims: ["sub", "exp"],
    });
    return { expires: payload.exp!, email: typeof payload.email === "string" ? payload.email : null, name: typeof payload.name === "string" ? payload.name : null };
  } catch {
    return null;
  }
};

export const hasSession = async (scope: AuthScope = "dashboard") => Boolean(await sessionUser(scope));
