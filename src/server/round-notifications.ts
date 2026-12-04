import { exactRoundPath, plural } from "@/app/dashboard/format";
import type { Round } from "./dashboard";

type SubmittedRound = Pick<Round, "id" | "project" | "session" | "number"> & { comments: number };

export const notifyRoundSubmitted = async (round: SubmittedRound) => {
  const webhook = process.env.QA_SLACK_WEBHOOK_URL?.trim();
  if (!webhook) return;
  const origin = URL.parse(process.env.QA_DASHBOARD_ORIGIN ?? "");
  if (
    !/^https:\/\/hooks\.slack\.com\/services\/[\w-]+\/[\w-]+\/[\w-]+$/.test(webhook) ||
    !origin || origin.protocol !== "https:" || origin.href !== origin.origin + "/"
  ) {
    console.warn("QA Studio Slack configuration is invalid", { round: round.id });
    return;
  }

  const link = new URL(exactRoundPath(round), origin).href;
  const text = `QA round submitted\n${round.project} · Round ${round.number} · ${plural(round.comments, "comment")}`;
  const signal = AbortSignal.timeout(5000);
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal,
      body: JSON.stringify({
        text: `${text}\nOpen round: ${link}`,
        mrkdwn: false,
        blocks: [
          { type: "section", text: { type: "plain_text", text } },
          { type: "context", elements: [{ type: "mrkdwn", text: `<${link}|Open round>` }] },
        ],
        unfurl_links: false,
        unfurl_media: false,
      }),
    });
    if (response.status === 200 && (await response.text()).trim() === "ok") return;
    console.warn("QA Studio Slack delivery failed", { round: round.id, status: response.status });
  } catch {
    console.warn("QA Studio Slack delivery failed", { round: round.id, reason: signal.aborted ? "timeout" : "request" });
  }
};
