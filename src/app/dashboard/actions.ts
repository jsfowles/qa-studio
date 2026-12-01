"use server";
import { revalidatePath } from "next/cache";
import { hasSession } from "../../server/auth";
import { database } from "../../server/database";
import { handoffInstructions } from "./format";
import { roundExport, roundPreview, removeFromDashboard, type Removal } from "../../server/dashboard";

export const handoffText = async (id: string, kind: "JSON" | "Prompt") => {
  if (!(await hasSession())) throw new Error("Sign in to copy a round.");
  const round = await roundExport(id);
  if (!round) throw new Error("Round not found.");
  const json = JSON.stringify(round.feedback, null, 2);
  const { branch, previewUrl } = round.feedback.project;
  return kind === "Prompt" ? handoffInstructions(round, branch, previewUrl) + "\n\n" + json : json;
};

export const handoffPreview = async (id: string) => {
  if (!(await hasSession())) throw new Error("Sign in to preview a round.");
  const round = await roundPreview(id);
  if (!round) throw new Error("Round not found.");
  const { branch, previewUrl } = round.feedback.project;
  return { instructions: handoffInstructions(round, branch, previewUrl), feedback: round.feedback };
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
