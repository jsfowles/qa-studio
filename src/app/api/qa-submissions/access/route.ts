import { exchangeCode, isCode, previewRequest, verifyGrant } from "@/server/preview-access";
import { isProjectPreview } from "@/server/projects";

const refused = () => new Response(null, { status: 403 });

export const OPTIONS = (request: Request) => previewRequest(request)?.reply(204) ?? refused();

/** Can this preview send rounds, and does it already have a valid reviewer grant? */
export const GET = async (request: Request) => {
  const from = previewRequest(request);
  if (!from) {
    // Readable from any page, so the widget can tell a reviewer the preview is not connected.
    const params = new URL(request.url).searchParams;
    const branchUrl = params.get("branchUrl") || "";
    const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
    return isProjectPreview(params.get("project") || "", branchUrl)
      ? Response.json({ branchUrl }, { status: 403, headers })
      : new Response(null, { status: 403, headers });
  }
  const reviewer = await verifyGrant(request, from.project, from.origin);
  return reviewer ? from.reply(200, { expires: reviewer.expires }) : from.reply(401);
};

/** Trades the sign-in page's one-time code for a grant. */
export const POST = async (request: Request) => {
  const from = previewRequest(request);
  if (!from) return refused();
  if (request.headers.get("content-type") !== "application/json") return from.reply(415);
  const body = await request.json().catch(() => null);
  if (!isCode(body?.code) || !isCode(body?.verifier)) return from.reply(400);
  const grant = await exchangeCode(from.project, from.origin, body.code, body.verifier);
  return grant ? from.reply(200, grant) : from.reply(401);
};
