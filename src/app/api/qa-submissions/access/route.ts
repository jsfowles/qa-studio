import { exchangeCode, isCode, previewHeaders, verifyGrant } from "../../../../server/preview-access";
import { isProjectPreview } from "../../../../server/projects";

// Called from a project's preview, so every reply carries that preview's CORS headers.
const preview = (request: Request) => {
  const project = new URL(request.url).searchParams.get("project") || "";
  const origin = request.headers.get("origin") || "";
  if (!isProjectPreview(project, origin)) return null;
  const reply = (status: number, value?: object) =>
    new Response(value ? JSON.stringify(value) : null, {
      status,
      headers: { ...previewHeaders(origin), "Content-Type": "application/json" },
    });
  return { project, origin, reply };
};
const refused = () => new Response(null, { status: 403 });

export const OPTIONS = (request: Request) => preview(request)?.reply(204) ?? refused();

/** Is this preview's grant still good? */
export const GET = async (request: Request) => {
  const from = preview(request);
  if (!from) return refused();
  const reviewer = await verifyGrant(request, from.project, from.origin);
  return reviewer ? from.reply(200, { expires: reviewer.expires }) : from.reply(401);
};

/** Trades the sign-in page's one-time code for a grant. */
export const POST = async (request: Request) => {
  const from = preview(request);
  if (!from) return refused();
  if (request.headers.get("content-type") !== "application/json") return from.reply(415);
  const body = await request.json().catch(() => null);
  if (!isCode(body?.code) || !isCode(body?.verifier)) return from.reply(400);
  const grant = await exchangeCode(from.project, from.origin, body.code, body.verifier);
  return grant ? from.reply(200, grant) : from.reply(401);
};
