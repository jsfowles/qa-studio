"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { hasSession } from "@/server/auth";
import { database } from "@/server/database";
import { handoffPrompt, roundExport, roundPreview, removeFromDashboard, type Removal } from "@/server/dashboard";

const origin = async () => {
  const sent = await headers();
  return sent.get("origin") ?? `https://${sent.get("host")}`;
};

export const handoffText = async (id: string, kind: "JSON" | "Prompt") => {
  if (!(await hasSession())) throw new Error("Sign in to copy a round.");
  const round = await (kind === "Prompt" ? roundPreview(id) : roundExport(id));
  if (!round) throw new Error("Round not found.");
  return kind === "Prompt" ? handoffPrompt(round, await origin()) : JSON.stringify(round.feedback, null, 2);
};

export const handoffPreview = async (id: string) => {
  if (!(await hasSession())) throw new Error("Sign in to preview a round.");
  const round = await roundPreview(id);
  if (!round) throw new Error("Round not found.");
  return { prompt: await handoffPrompt(round, await origin()), feedback: round.feedback };
};

export const markHandedOff = async (id: string) => {
  if (!(await hasSession())) throw new Error("Sign in to hand off a round.");
  await database()`UPDATE qa_rounds SET handed_at=coalesce(handed_at,now()) WHERE id=${id}`;
  revalidatePath("/dashboard", "layout");
};

export const removeItem = async (target: Removal) => {
  if (!(await hasSession())) throw new Error("Sign in to remove QA feedback.");
  await removeFromDashboard(target);
  revalidatePath("/dashboard", "layout");
};
