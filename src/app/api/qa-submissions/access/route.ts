import { sessionExpiry } from "../../../auth";
import { challengePattern, exchangeCode, issueCode, registered, verifyAccess, widgetHeaders } from "../../../../server/widget-access";

const handle = async (request: Request) => {
  const url = new URL(request.url);
  const project = url.searchParams.get("project") || "";
  const source = request.headers.get("origin") || "";
  const issuing = request.method === "POST" && source === url.origin;
  const origin = issuing ? url.searchParams.get("origin") || "" : source;
  if (!registered(project, origin)) return new Response(null, { status: 403 });
  const headers = widgetHeaders(origin);
  const reply = (status: number, value?: object) => new Response(value ? JSON.stringify(value) : null, {
    status, headers: { ...headers, "Content-Type": "application/json" },
  });
  if (request.method === "OPTIONS") return reply(204);
  if (request.method === "GET") {
    const expires = await verifyAccess(request, project, origin);
    return expires ? reply(200, { expires }) : reply(401);
  }
  if (request.headers.get("content-type") !== "application/json") return reply(415);
  const body = await request.json().catch(() => null);
  if (issuing) {
    const expires = await sessionExpiry("submission");
    if (!expires) return reply(401);
    if (typeof body?.challenge !== "string" || !challengePattern.test(body.challenge)) return reply(400);
    return reply(200, { code: await issueCode(project, origin, body.challenge, expires) });
  }
  if (![body?.code, body?.verifier].every(v => typeof v === "string" && challengePattern.test(v))) return reply(400);
  const grant = await exchangeCode(project, origin, body.code, body.verifier);
  return grant ? reply(200, grant) : reply(401);
};

export { handle as GET, handle as POST, handle as OPTIONS };
