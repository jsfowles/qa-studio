import { createHash } from "node:crypto";
import { z } from "zod";
import { feedbackSchema } from "../widget/model.ts";

const demoFeedbackSchema = feedbackSchema.extend({ prompt: z.string() });

export const isDemoPath = (path: string) => ["/prototype", "/prototype/", "/prototype/index.html"].includes(path);

const parseFeedback = (payload: unknown, matchesReviewPage: (url: URL) => boolean, projectId = "page-feedback") => {
  const parsed = demoFeedbackSchema.safeParse(payload);
  if (!parsed.success) return null;

  const { project, batch } = parsed.data;
  const previewUrl = new URL(project.previewUrl);

  if (
    project.id !== projectId ||
    batch.projectId !== project.id ||
    !matchesReviewPage(previewUrl) ||
    !project.origins.every((value) => new URL(value).origin === previewUrl.origin) ||
    !batch.annotations.every((item) => matchesReviewPage(new URL(item.capture.url)))
  ) {
    return null;
  }

  const id = createHash("sha256").update(JSON.stringify([project, batch.annotations])).digest("hex");
  return { id, feedback: parsed.data };
};

export const parseDemoFeedback = (payload: unknown, origin: string) =>
  parseFeedback(payload, (url) => url.origin === origin && isDemoPath(url.pathname));

export const deployedDemoEnabled = () => process.env.QA_STUDIO_DEMO === "1";

export const parseProjectFeedback = (payload: unknown, project: string, origin: string) =>
  parseFeedback(payload, url => url.origin === origin, project);
