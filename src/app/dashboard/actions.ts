"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { hasSession, sessionUser } from "@/server/auth";
import { reopenComment } from "@/server/check-offs";
import { database } from "@/server/database";
import { handoffPrompt, roundExport, roundPreview, removeFromDashboard, type Removal } from "@/server/dashboard";
import { claimRoundCompletion, notificationReviewer, readRoundHandoff, scheduleRoundNotification } from "@/server/round-notifications";

const origin = async () => {
  const sent = await headers();
  return sent.get("origin") ?? `https://${sent.get("host")}`;
};

// The round's JSON, or one comment's when a comment is named.
const pick = <T extends { feedback: { batch: { annotations: { id: string }[] } } }>(round: T | null, comment?: string) => {
  if (!round) throw new Error("Round not found.");
  const json = comment ? round.feedback.batch.annotations.find((item) => item.id === comment) : round.feedback;
  if (!json) throw new Error("Comment not found.");
  return { round, json };
};

export const handoffText = async (id: string, kind: "JSON" | "Prompt", comment?: string) => {
  if (!(await hasSession())) throw new Error("Sign in to copy a round.");
  if (kind === "JSON") {
    const { json, round } = pick(await roundExport(id, comment), comment);
    return { text: JSON.stringify(json, null, 2), imagesOmitted: round.imagesOmitted };
  }
  const { round } = pick(await roundPreview(id, comment), comment);
  return { text: await handoffPrompt(round, await origin()), imagesOmitted: false };
};

export const handoffPreview = async (id: string, comment?: string) => {
  if (!(await hasSession())) throw new Error("Sign in to preview a round.");
  const { round, json } = pick(await roundPreview(id, comment), comment);
  return { prompt: await handoffPrompt(round, await origin()), json };
};

export const markHandedOff = async (id: string) => {
  const user = await sessionUser();
  if (!user) throw new Error("Sign in to hand off a round.");
  const saved = await database().begin(async (tx) => {
    const [handoff] = await tx`
      UPDATE qa_rounds SET handed_at=now(), handed_by=${notificationReviewer(user)}
      WHERE id=${id} AND handed_at IS NULL
      RETURNING id`;
    if (handoff) {
      const completed = await claimRoundCompletion(tx, id);
      return { round: completed ?? await readRoundHandoff(tx, id), completed };
    }
  });
  if (saved) {
    scheduleRoundNotification({ ...saved.round, event: "handedOff" });
    if (saved.completed) scheduleRoundNotification({ ...saved.completed, event: "completed" });
  }
  revalidatePath("/dashboard", "layout");
};

export const reopen = async (round: string, comment: string) => {
  if (!(await hasSession())) throw new Error("Sign in to reopen a comment.");
  await reopenComment(round, comment);
  revalidatePath("/dashboard", "layout");
};

export const removeItem = async (target: Removal) => {
  if (!(await hasSession())) throw new Error("Sign in to remove QA feedback.");
  await removeFromDashboard(target);
  revalidatePath("/dashboard", "layout");
};
