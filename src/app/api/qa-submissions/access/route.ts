import { issueSessionCode, challengePattern, exchangeCode, verifyAccess, widgetHeaders } from "../../../../server/widget-access";
import { isProjectPreview } from "../../../../server/projects";

const handle = async (request: Request) => {
  const url = new URL(request.url);
  const project = url.searchParams.get("project") || "";
  const source = request.headers.get("origin") || "";
  const issuing = request.method === "POST" && source === url.origin;
  const origin = issuing ? url.searchParams.get("origin") || "" : source;
  if (!isProjectPreview(project, origin)) return new Response(null, { status: 403 });
  const headers = widgetHeaders(origin);
  const reply = (status: number, value?: object) => new Response(value ? JSON.stringify(value) : null, {
    status, headers: { ...headers, "Content-Type": "application/json" },
  });
  if (request.method === "OPTIONS") return reply(204);
  if (request.method === "GET") {
    const expires = await verifyAccess(request, project, origin);
    return expires ? reply(200, { expires: expires.expires }) : reply(401);
  }
  if (request.headers.get("content-type") !== "application/json") return reply(415);
  const body = await request.json().catch(() => null);
  if (issuing) return issueSessionCode("submission", project, origin, body?.challenge);
  if (![body?.code, body?.verifier].every(v => typeof v === "string" && challengePattern.test(v))) return reply(400);
  const grant = await exchangeCode(project, origin, body.code, body.verifier);
  return grant ? reply(200, grant) : reply(401);
};

export { handle as GET, handle as POST, handle as OPTIONS };
