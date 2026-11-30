import { issueSessionCode } from "../../../server/widget-access";

// The dashboard session cookie is only sent to /dashboard paths.
export const POST = async (request: Request) => {
  const url = new URL(request.url);
  if (request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
  if (request.headers.get("content-type") !== "application/json") return new Response(null, { status: 415 });
  const body = await request.json().catch(() => null);
  return issueSessionCode("dashboard", url.searchParams.get("project") || "", url.searchParams.get("origin") || "", body?.challenge);
};
