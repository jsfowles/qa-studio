import { getAuthConfig, startSession, verifyGoogle } from "../../../../server/auth";

export const POST = async (request: Request) => {
  const config = getAuthConfig();
  if (!config) {
    return new Response(null, { status: 503 });
  }
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  if (!host || (origin !== `https://${host}` && origin !== `http://${host}`)) {
    return new Response(null, { status: 403 });
  }
  if (request.headers.get("content-type") !== "application/json") {
    return new Response(null, { status: 415 });
  }

  const body = await request.json().catch(() => null);
  const credential: unknown = body?.credential;
  if (typeof credential !== "string" || !credential || credential.length > 20_000) {
    return new Response(null, { status: 400 });
  }

  const subject = await verifyGoogle(credential, config).catch(() => null);
  if (!subject) {
    return new Response(null, { status: 401 });
  }

  await startSession(subject, config);
  return new Response(null, { status: 204 });
};
