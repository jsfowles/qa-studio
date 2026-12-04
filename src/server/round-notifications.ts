import { after } from "next/server";
import type { TransactionSql } from "postgres";
import { exactRoundPath, plural, sessionKind, splitComment } from "@/app/dashboard/format";
import { priorityNames } from "@/widget/model";
import type { Round } from "./dashboard";
import type { RoundReceipt } from "./round-intake";

type RoundLink = Pick<Round, "id" | "project" | "session" | "number">;
type RoundHandoff = RoundLink & Pick<Round, "ref" | "branch"> & {
  handedBy: string | null;
  comments: number;
  checked: number;
};
type SubmittedRound = Extract<RoundReceipt, { status: "created" }>;
type HandoffNotification = RoundHandoff & { event: "handedOff" | "completed" };
type RoundNotification = (SubmittedRound & { event: "submitted" }) | HandoffNotification;

const priorities = Object.keys(priorityNames);
const visibleComments = 5;

const shortLine = (value: string, limit: number) => {
  const line = value.replace(/\s+/g, " ").trim();
  const characters = Array.from(line);
  return characters.length <= limit ? line : characters.slice(0, limit - 1).join("").trimEnd() + "…";
};

export const notificationReviewer = ({ name, email }: SubmittedRound["reviewer"]) =>
  shortLine(name?.trim() || email?.split("@")[0] || "", 80) || null;

const submissionText = (round: SubmittedRound) => {
  const reviewer = notificationReviewer(round.reviewer) ?? "Unknown reviewer";
  const byline = [
    `Submitted by ${reviewer}`,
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

const handoffText = (round: HandoffNotification) => {
  const kind = sessionKind(round.session);
  const branch = round.branch || (kind === "branch" ? round.session : null);
  const context = [
    round.project,
    `Round ${round.number}`,
    kind === "ticket" && round.session,
    round.ref !== "none" && `PR #${round.ref}`,
    round.ref === "none" && branch && shortLine(branch, 100),
  ].filter(Boolean).join(" · ");
  const count = `${round.checked} of ${plural(round.comments, "comment")}`;
  const progress = round.checked ? `QA Studio MCP checked off ${count}.`
    : round.comments ? `${count} checked off.` : "No comments to check off.";
  return [
    round.event === "completed" ? "QA verified and handoff complete" : "QA handoff confirmed",
    context,
    round.handedBy ? `Handoff confirmed by ${round.handedBy}.` : "Handoff confirmer was not recorded.",
    progress,
  ].join("\n");
};

export const readRoundHandoff = async (tx: TransactionSql, id: string) => {
  const [round] = await tx<RoundHandoff[]>`
    SELECT id, project, session, number, ref, export->'project'->>'branch' AS branch, handed_by AS "handedBy",
      stats.comments, stats.checked
    FROM qa_rounds CROSS JOIN (
      SELECT count(*)::int AS comments, count(done_at)::int AS checked FROM qa_comments WHERE round_id=${id}
    ) stats WHERE id=${id}`;
  return round;
};

// Both callers hold the round lock until they commit, so only the last step can claim completion.
export const claimRoundCompletion = async (tx: TransactionSql, id: string) => {
  const [claimed] = await tx`
    UPDATE qa_rounds SET completion_notified_at=now()
    WHERE id=${id} AND handed_at IS NOT NULL AND completion_notified_at IS NULL
      AND EXISTS (SELECT 1 FROM qa_comments WHERE round_id=${id})
      AND NOT EXISTS (SELECT 1 FROM qa_comments WHERE round_id=${id} AND done_at IS NULL)
    RETURNING id`;
  if (claimed) return readRoundHandoff(tx, id);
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
  const text = round.event === "submitted" ? submissionText(round) : handoffText(round);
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
