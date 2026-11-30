import { randomUUID } from "node:crypto";
import { defaultBreakpoints, type FeedbackFile } from "../../src/widget/model";

export const preview = "https://deploy-preview-1544--mangomint-www.netlify.app";
export const pngImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

type Options = { project?: string; origin?: string; branch?: string; pr?: string; comments?: string[]; screenshot?: string };

/** The JSON a widget sends for one round. */
export const widgetExport = ({
  project = "mangomint/mt-www",
  origin = preview,
  branch,
  pr,
  comments = ["Make this heading larger."],
  screenshot,
}: Options = {}): FeedbackFile => ({
  format: "qa-studio",
  version: 1,
  exportedAt: new Date().toISOString(),
  project: {
    id: project,
    name: "mt-www",
    previewUrl: `${origin}/`,
    origins: [origin],
    breakpoints: defaultBreakpoints,
    ...(pr ? { pr } : {}),
    ...(branch ? { branch } : {}),
  },
  batch: {
    id: randomUUID(),
    projectId: project,
    title: "mt-www feedback",
    annotations: comments.map((comment) => ({
      id: randomUUID(),
      comment,
      priority: "medium" as const,
      capture: {
        url: `${origin}/pricing/`,
        path: "/pricing/",
        selector: "#hero",
        element: "h1#hero: Pricing",
        text: "Pricing",
        classes: "",
        rect: { x: 0, y: 0, width: 320, height: 48 },
        point: { x: 12, y: 12 },
        viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0 },
        breakpoint: defaultBreakpoints[2],
      },
      marks: [],
      screenshot: screenshot ?? null,
      createdAt: new Date().toISOString(),
    })),
  },
});
