import { sessionUser } from "../../../../server/auth";
import { isCode, issueCode } from "../../../../server/preview-access";

/** The sign-in page asks for a one-time code to hand to the preview that opened it. */
export const POST = async (request: Request) => {
  const url = new URL(request.url);
  if (request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
  if (request.headers.get("content-type") !== "application/json") return new Response(null, { status: 415 });
  const body = await request.json().catch(() => null);
  if (!isCode(body?.challenge)) return new Response(null, { status: 400 });
  const reviewer = await sessionUser();
  if (!reviewer) return new Response(null, { status: 401 });
  const code = await issueCode(reviewer, url.searchParams.get("project") || "", url.searchParams.get("origin") || "", body.challenge);
  return code
    ? Response.json({ code }, { headers: { "Cache-Control": "no-store" } })
    : new Response(null, { status: 403 });
};
