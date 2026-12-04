import { after } from "next/server";
import { previewRequest, verifyGrant } from "@/server/preview-access";
import { receiveRound } from "@/server/round-intake";
import { notifyRoundSubmitted } from "@/server/round-notifications";
import { roundRequestLimit } from "@/widget/model";

const refused = () => Response.json({ error: "This preview isn’t connected to that project." }, { status: 403 });

export const OPTIONS = (request: Request) => previewRequest(request)?.reply(204) ?? refused();

/** A signed-in reviewer sends a round from a project's preview. */
export const POST = async (request: Request) => {
  const from = previewRequest(request);
  if (!from) return refused();
  const reviewer = await verifyGrant(request, from.project, from.origin);
  if (!reviewer) return from.reply(401, { error: "Sign in to continue." });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return from.reply(415, { error: "Send a QA Studio JSON export." });
  }
  const tooLarge = () => from.reply(413, { error: "The QA export is too large." });
  if (Number(request.headers.get("content-length")) > roundRequestLimit) return tooLarge();
  const body = await request.arrayBuffer();
  if (body.byteLength > roundRequestLimit) return tooLarge();

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return from.reply(400, { error: "The QA export is invalid JSON." });
  }
  const byComment = new URL(request.url).searchParams.get("receipts") === "by-comment";
  const receipt = await receiveRound(payload, { ...from, byComment }, reviewer).catch(() => undefined);
  if (receipt === undefined) {
    return from.reply(503, { error: "QA Studio couldn’t save the round. Your drafts are kept." });
  }
  if (!receipt) return from.reply(400, { error: "The feedback doesn’t match this preview." });
  if (receipt.status === "created") {
    try {
      after(() => notifyRoundSubmitted(receipt));
    } catch {
      console.warn("QA Studio could not schedule Slack delivery", { round: receipt.id });
    }
  }
  const { id, comments, rounds } = receipt;
  return from.reply(receipt.status === "created" ? 201 : 200,
    rounds ? { id, comments: Object.keys(rounds).length, rounds } : { id, comments });
};
