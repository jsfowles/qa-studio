import { previewRequest, verifyGrant } from "@/server/preview-access";
import { attachImage, imageLimit } from "@/server/round-intake";
import { imageTypes } from "@/widget/model";
import { isCommentId, isRoundId } from "@/widget/round-view";

type Context = { params: Promise<{ round: string; comment: string }> };
const refused = () => new Response(null, { status: 403 });

export const OPTIONS = (request: Request) => previewRequest(request)?.reply(204) ?? refused();

/** The widget sends each comment's image on its own, after the round. */
export const PUT = async (request: Request, { params }: Context) => {
  const from = previewRequest(request);
  if (!from) return refused();
  const reviewer = await verifyGrant(request, from.project, from.origin);
  if (!reviewer) return from.reply(401);
  const type = request.headers.get("content-type") || "";
  if (!imageTypes.includes(type)) return from.reply(415);
  if (Number(request.headers.get("content-length")) > imageLimit) return from.reply(413);
  const bytes = Buffer.from(await request.arrayBuffer());
  if (!bytes.byteLength || bytes.byteLength > imageLimit) return from.reply(bytes.byteLength ? 413 : 400);
  const { round, comment } = await params;
  if (!isRoundId(round) || !isCommentId(comment.toLowerCase())) return from.reply(404);
  try {
    return from.reply((await attachImage({ round, comment, project: from.project, origin: from.origin }, reviewer, { type, bytes })) ? 204 : 404);
  } catch {
    return from.reply(503);
  }
};
