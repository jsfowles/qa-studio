import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";

const googleKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs")
);
const issuer = "qa-studio";
const audience = "qa-studio-dashboard";
const sessionCookie = "qa-studio-dashboard";
const sessionAge = 8 * 60 * 60;

export const getAuthConfig = () => {
  const clientId = process.env.QA_GOOGLE_CLIENT_ID?.trim();
  const domain = process.env.QA_GOOGLE_DOMAIN?.trim().toLowerCase();
  const email = process.env.QA_GOOGLE_ALLOWED_EMAIL?.trim().toLowerCase();
  const secret = new TextEncoder().encode(process.env.QA_SESSION_SECRET ?? "");

  if (!clientId || !domain || !email?.endsWith(`@${domain}`) || secret.length < 32) {
    return null;
  }
  return { clientId, domain, email, secret };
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
    payload.email.toLowerCase() !== config.email ||
    !payload.sub
  ) {
    throw new Error("The Google account is not allowed.");
  }
  return payload.sub;
};

export const startSession = async (subject: string, config: AuthConfig) => {
  const token = await new SignJWT({ email: config.email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(`${sessionAge}s`)
    .sign(config.secret);

  (await cookies()).set(sessionCookie, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/dashboard",
    maxAge: sessionAge,
  });
};

export const hasSession = async () => {
  const config = getAuthConfig();
  const token = (await cookies()).get(sessionCookie)?.value;
  if (!config || !token) return false;

  try {
    const { payload } = await jwtVerify(token, config.secret, {
      issuer,
      audience,
      algorithms: ["HS256"],
      requiredClaims: ["sub", "exp"],
    });
    return payload.email === config.email;
  } catch {
    return false;
  }
};
