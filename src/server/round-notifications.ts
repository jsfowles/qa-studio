import { after } from "next/server";
import type { TransactionSql } from "postgres";
import { exactRoundPath, plural, sessionKind, splitComment } from "@/app/dashboard/format";
import { priorityNames } from "@/widget/model";
import type { Round } from "./dashboard";
import type { RoundReceipt } from "./round-intake";

type RoundLink = Pick<Round, "id" | "project" | "session" | "number">;
type SubmittedRound = Extract<RoundReceipt, { status: "created" }>;
type RoundNotification =
  | (SubmittedRound & { event: "submitted" })
  | (RoundLink & { event: "handedOff" | "completed" });

const priorities = Object.keys(priorityNames);
const visibleComments = 5;

const shortLine = (value: string, limit: number) => {
  const line = value.replace(/\s+/g, " ").trim();
  const characters = Array.from(line);
  return characters.length <= limit ? line : characters.slice(0, limit - 1).join("").trimEnd() + "…";
};

const submissionText = (round: SubmittedRound) => {
  const reviewer = round.reviewer.name?.trim() || round.reviewer.email?.split("@")[0] || "Unknown reviewer";
  const byline = [
    `Submitted by ${shortLine(reviewer, 80)}`,
    sessionKind(round.session) === "ticket" && round.session,
    round.ref !== "none" && `PR #${round.ref}`,
  ].filter(Boolean).join(" · ");
  const comments = round.annotations
    .map(({ comment, priority }, index) => ({ comment, priority, number: index + 1 }))
    .sort((a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority))
    .slice(0, visibleComments)
    .map(({ comment, priority, number }) =>
      `• ${priorityNames[priority]} · #${number} ${shortLine(splitComment(comment).title, 120)}`,
    );
  const remaining = round.comments - comments.length;
  if (remaining) comments.push(`…and ${plural(remaining, "more comment")}`);
  return [
    "QA round submitted",
    `${round.project} · Round ${round.number} · ${plural(round.comments, "comment")}`,
    byline,
    "",
    ...comments,
  ].join("\n");
};

// Both callers hold the round lock until they commit, so only the last step can claim completion.
export const claimRoundCompletion = async (tx: TransactionSql, id: string) => {
  const [round] = await tx<RoundLink[]>`
    UPDATE qa_rounds SET completion_notified_at=now()
    WHERE id=${id} AND handed_at IS NOT NULL AND completion_notified_at IS NULL
      AND EXISTS (SELECT 1 FROM qa_comments WHERE round_id=${id})
      AND NOT EXISTS (SELECT 1 FROM qa_comments WHERE round_id=${id} AND done_at IS NULL)
    RETURNING id, project, session, number`;
  return round;
};

const notifyRound = async (round: RoundNotification) => {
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
  const text = round.event === "submitted"
    ? submissionText(round)
    : [
        round.event === "completed" ? "QA verified and handoff complete" : "QA handoff confirmed",
        `${round.project} · Round ${round.number}`,
      ].join("\n");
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

export const scheduleRoundNotification = (round: RoundNotification) => {
  try {
    after(() => notifyRound(round));
  } catch {
    console.warn("QA Studio could not schedule Slack delivery", { round: round.id });
  }
};
