import { createHash, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";

const googleKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs")
);
const issuer = "qa-studio";
const cookieName = "qa-studio-reviewer";
const sessionAge = 8 * 60 * 60;

export const getAuthConfig = () => {
  const clientId = process.env.QA_GOOGLE_CLIENT_ID?.trim();
  const domain = process.env.QA_GOOGLE_DOMAIN?.trim().toLowerCase();
  const secret = new TextEncoder().encode(process.env.QA_SESSION_SECRET ?? "");
  if (!clientId || !domain || secret.length < 32) return null;
  return { clientId, domain, secret };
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

export const startSession = async (user: { subject: string; email: string; name: string | null }, config: AuthConfig) => {
  const token = await new SignJWT({ email: user.email, name: user.name })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(issuer)
    .setAudience(cookieName)
    .setSubject(user.subject)
    .setIssuedAt()
    .setExpirationTime(`${sessionAge}s`)
    .sign(config.secret);

  (await cookies()).set(cookieName, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: sessionAge,
  });
};

export const endSession = async () => (await cookies()).delete(cookieName);

const imageAudience = "qa-studio-round-images";

/** A day-long pass to one round's images, for the links in a hand-off prompt. */
export const issueImagePass = async (round: string) => {
  const config = getAuthConfig();
  if (!config) throw new Error("QA Studio sign-in is not configured.");
  return new SignJWT({ round })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(issuer)
    .setAudience(imageAudience)
    .setExpirationTime("24h")
    .sign(config.secret);
};

export const hasImagePass = async (pass: string | null, round: string) => {
  const config = getAuthConfig();
  if (!config || !pass) return false;
  try {
    const { payload } = await jwtVerify(pass, config.secret, {
      issuer,
      audience: imageAudience,
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    });
    return payload.round === round;
  } catch {
    return false;
  }
};

/** Whether a request carries the token that lets a coding agent read rounds and check comments off. */
export const hasAgentToken = (request: Request) => {
  const token = process.env.QA_AGENT_TOKEN ?? "";
  const sent = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (token.length < 32 || !sent) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(token), digest(sent));
};

/** The signed-in reviewer, for the dashboard and for granting a preview. */
export const sessionUser = async () => {
  const config = getAuthConfig();
  if (!config) return null;
  const token = (await cookies()).get(cookieName)?.value;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, config.secret, {
      issuer,
      audience: cookieName,
      algorithms: ["HS256"],
      requiredClaims: ["sub", "exp"],
    });
    return { expires: payload.exp!, email: typeof payload.email === "string" ? payload.email : null, name: typeof payload.name === "string" ? payload.name : null };
  } catch {
    return null;
  }
};

export const hasSession = async () => Boolean(await sessionUser());
