import { isCode } from "@/server/preview-access";
import { exchangeRoundHandoff, roundViewRequest, viewDrawing, viewRound } from "@/server/round-view";
import { getScreenshot } from "@/server/screenshots";
import { imageTypes } from "@/widget/model";
import { isCommentId, isRoundId } from "@/widget/round-view";

type Context = { params: Promise<{ round: string }> };

const responseHeaders = (request: Request) => {
  const origin = request.headers.get("origin");
  return {
    ...(origin && origin !== "null" && { "Access-Control-Allow-Origin": origin }),
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  };
};

export const OPTIONS = (request: Request) => new Response(null, { status: 204, headers: responseHeaders(request) });

export const POST = async (request: Request, { params }: Context) => {
  const { round } = await params;
  const headers = responseHeaders(request);
  if (!isRoundId(round)) return new Response(null, { status: 404, headers });
  const body = await request.json().catch(() => null);
  if (typeof body?.code !== "string" || body.code.length > 1000 || !isCode(body?.verifier)) {
    return new Response(null, { status: 400, headers });
  }
  const grant = await exchangeRoundHandoff(request, round, body.code, body.verifier);
  return grant ? Response.json(grant, { headers }) : new Response(null, { status: 401, headers });
};

export const GET = async (request: Request, { params }: Context) => {
  const { round } = await params;
  const headers = responseHeaders(request);
  const empty = (status: number) => new Response(null, { status, headers });
  if (!isRoundId(round)) return empty(404);
  if (!(await roundViewRequest(request, round))) return empty(401);
  const query = new URL(request.url).searchParams;
  const drawing = query.get("drawing");
  const image = query.get("image");
  if (image !== null) {
    if (!isCommentId(image.toLowerCase())) return empty(404);
    const file = await getScreenshot(round, image);
    if (!file || !imageTypes.includes(file.content_type)) return empty(404);
    return new Response(new Uint8Array(file.image), { headers: { ...headers, "Content-Type": file.content_type } });
  }
  if (drawing !== null) {
    if (!isCommentId(drawing.toLowerCase())) return empty(404);
    const marks = await viewDrawing(round, drawing);
    return marks ? Response.json(marks, { headers }) : empty(404);
  }
  const data = await viewRound(round);
  return data ? Response.json(data, { headers }) : empty(404);
};
