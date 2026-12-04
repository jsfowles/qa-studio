import { z } from "zod";

const pointSchema = z.object({
  x: z.number(),
  y: z.number(),
});
const rectSchema = pointSchema.extend({
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
const breakpointId = z.enum(["mobile", "tablet", "desktop"]);
export const breakpointSchema = z.object({
  id: breakpointId,
  label: z.string().max(40),
  min: z.number().nonnegative(),
  max: z.number().positive().nullable(),
});
export type Breakpoint = z.infer<typeof breakpointSchema>;
export type Point = z.infer<typeof pointSchema>;
export type Rect = z.infer<typeof rectSchema>;
export const defaultBreakpoints: Breakpoint[] = [
  { id: "mobile", label: "Mobile", min: 0, max: 768 },
  { id: "tablet", label: "Tablet", min: 768, max: 1100 },
  { id: "desktop", label: "Desktop", min: 1100, max: null },
];
export const validBreakpointRanges = (ranges: Breakpoint[]) =>
  new Set(ranges.map((range) => range.id)).size === 3 &&
  ranges.every((range, index) =>
    range.min === (index === 0 ? 0 : ranges[index - 1].max) &&
    (index === ranges.length - 1 ? range.max === null : range.max !== null && range.max > range.min),
  );

const frameSchema = z.object({
  width: z.number().int().min(1).max(20000),
  height: z.number().int().min(1).max(20000),
  scrollX: z.number(),
  scrollY: z.number(),
});
const captureSchema = z.object({
  url: z.url().max(4000),
  path: z.string().max(2000),
  selector: z.string().max(8000),
  element: z.string().max(400),
  text: z.string().max(2000),
  classes: z.string().max(4000),
  rect: rectSchema,
  point: pointSchema,
  viewport: frameSchema,
  breakpoint: breakpointSchema,
});
export type Capture = z.infer<typeof captureSchema>;
export const drawingTools = ["arrow", "line", "rectangle"] as const;
export type DrawingTool = (typeof drawingTools)[number];

const markSchema = z.object({
  id: z.uuid(),
  kind: z.enum(drawingTools),
  points: z.array(pointSchema).min(2).max(1500),
  color: z.enum(["red", "amber", "blue"]),
  frame: frameSchema.optional(),
  anchors: z
    .array(
      z.object({ selector: z.string().min(1).max(8000), rect: rectSchema }),
    )
    .min(1)
    .max(2)
    .optional(),
});
export type Mark = z.infer<typeof markSchema>;
const webUrl = z.url({ protocol: /^https?$/ })
  .max(4000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return !url.username && !url.password;
    } catch {
      return false;
    }
  }, "Use an HTTP or HTTPS page URL.");
const targetSchema = z
  .object({
    breakpoints: z.array(breakpointId).min(1).max(3),
    min: z.number().int().nonnegative().max(20000).optional(),
    max: z.number().int().positive().max(20000).optional(),
  })
  .refine(
    (v) => v.min === undefined || v.max === undefined || v.min <= v.max,
    "The end width must be at least the start width.",
  );
export const imageTypes: readonly string[] = ["image/png", "image/jpeg", "image/webp"];
const screenshotPattern = new RegExp(`^data:(?:${imageTypes.join("|")});base64,[A-Za-z0-9+/=]+$`);
export const annotationSchema = z.object({
  id: z.uuid(),
  comment: z.string().trim().min(1).max(4000),
  priority: z.enum(["high", "medium", "low"]),
  repeatAsk: z.boolean().optional(),
  capture: captureSchema,
  targets: targetSchema.optional(),
  video: webUrl.optional(),
  marks: z.array(markSchema).max(50),
  screenshot: z
    .string()
    .max(2000000)
    .regex(screenshotPattern)
    .nullable(),
  imageType: z.enum(["capture", "upload"]).optional(),
  imageFrame: z.object({ rect: rectSchema }).optional(),
  createdAt: z.iso.datetime(),
});
export type Annotation = z.infer<typeof annotationSchema>;
const projectSchema = z.object({
  pr: z.string().regex(/^[1-9]\d{0,9}$/).optional(),
  branch: z.string().min(1).max(255).optional(),
  // The build a reviewer saw, as the preview page reports it. Nothing checks these against the host.
  deploy: z.string().regex(/^[A-Za-z0-9-]{1,64}$/).optional(),
  commit: z.string().regex(/^[0-9a-f]{7,40}$/).optional(),
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(160),
  previewUrl: webUrl,
  origins: z.array(webUrl).min(1).max(30),
  breakpoints: z.array(breakpointSchema).length(3),
});
export type Project = z.infer<typeof projectSchema>;

export const feedbackFileLimit = 25_000_000;
/** The most one request to QA Studio can carry. */
export const roundRequestLimit = 4_000_000;
export const feedbackSchema = z
  .object({
    format: z.literal("qa-studio"),
    version: z.literal(1),
    exportedAt: z.iso.datetime(),
    project: projectSchema,
    batch: z.object({
      id: z.uuid(),
      projectId: z.string().min(1).max(80),
      title: z.string().trim().min(1).max(160),
      annotations: z
        .array(
          annotationSchema.extend({
            capture: captureSchema.extend({ url: webUrl }),
          }),
        )
        .min(1)
        .max(500),
    }),
  });
export type FeedbackFile = z.infer<typeof feedbackSchema>;
export const priorityNames = {
  high: "High",
  medium: "Medium",
  low: "Low",
} as const;
export function breakpointAt(project: Pick<Project, "breakpoints">, width: number): Breakpoint {
  const result = project.breakpoints.find(
    (bp) => width >= bp.min && (bp.max === null || width < bp.max),
  );
  if (!result) throw new Error("No breakpoint matches this width.");
  return result;
}

type ScopedComment = Pick<Annotation, "targets"> & { capture: Pick<Capture, "breakpoint"> };

export function targetsOf(item: ScopedComment) {
  return item.targets || { breakpoints: [item.capture.breakpoint.id] };
}
export function appliesAt(item: ScopedComment, width: number, bp: Breakpoint) {
  const t = targetsOf(item);
  return (
    t.breakpoints.includes(bp.id) &&
    (t.min === undefined || width >= t.min) &&
    (t.max === undefined || width <= t.max)
  );
}
export function targetLabel(item: Annotation) {
  const t = targetsOf(item);
  const names =
    t.breakpoints.length === 3
      ? "All sizes"
      : t.breakpoints.map((id) => id[0].toUpperCase() + id.slice(1)).join(", ");
  const range =
    t.min !== undefined || t.max !== undefined
      ? ` · ${t.min ?? 0}${t.max === undefined ? "+" : `-${t.max}`}px`
      : "";
  return names + range;
}
