import { isCode, previewRequest, verifyGrant } from "@/server/preview-access";
import { iconLimit, isPng, saveIcon } from "@/server/round-intake";

const refused = () => new Response(null, { status: 403 });

export const OPTIONS = (request: Request) => previewRequest(request)?.reply(204) ?? refused();

/** After a round, the widget sends the preview's own icon, drawn as a PNG, with a fingerprint of the original file. */
export const PUT = async (request: Request) => {
  const from = previewRequest(request);
  if (!from) return refused();
  const reviewer = await verifyGrant(request, from.project, from.origin);
  if (!reviewer) return from.reply(401);
  if (request.headers.get("content-type") !== "image/png") return from.reply(415);
  if (Number(request.headers.get("content-length")) > iconLimit) return from.reply(413);
  const source = new URL(request.url).searchParams.get("source");
  if (!isCode(source)) return from.reply(400);
  const bytes = Buffer.from(await request.arrayBuffer());
  if (bytes.byteLength > iconLimit) return from.reply(413);
  if (!isPng(bytes)) return from.reply(400);
  try {
    return from.reply((await saveIcon(from.project, { bytes, source })) ? 204 : 404);
  } catch {
    return from.reply(503);
  }
};
