import { z } from "zod";

export const reviewPilotProject = "cfe0661e-dc27-4240-ab23-0b5c0c8ac6af";
export const reviewPilotSlug = "mt-www-grow-130";

export const batchLimit = 4_200_000;

export const pointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export const rectSchema = pointSchema.extend({
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export const breakpointSchema = z.object({
  id: z.enum(["mobile", "tablet", "desktop"]),
  label: z.string().max(40),
  min: z.number().nonnegative(),
  max: z.number().positive().nullable(),
});
export type Breakpoint = z.infer<typeof breakpointSchema>;
export type Point = z.infer<typeof pointSchema>;
export type Rect = z.infer<typeof rectSchema>;
export function linearIssueKey(value?: string) {
  if (!value || !URL.canParse(value)) return "";
  const url = new URL(value);
  if (url.origin !== "https://linear.app" || url.username || url.password) return "";
  return url.pathname.match(/^\/[^/]+\/issue\/([a-z][a-z0-9]*-\d+)(?:\/|$)/i)?.[1].toUpperCase() ?? "";
}

export const linearIssueSchema = z.string().trim().max(4000)
  .refine((url) => url === "" || Boolean(linearIssueKey(url)), "Paste a Linear issue URL.");

export type Project = {
  id: string;
  name: string;
  repo: string;
  repoName?: string;
  linearIssue?: string;
  archivedAt?: string;
  branch: string;
  baseSha: string;
  previewUrl: string;
  origins: string[];
  breakpoints: Breakpoint[];
};
export const projectInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  repoName: z.string().trim().max(100).optional(),
  linearIssue: linearIssueSchema.optional(),
  previewUrl: z
    .string()
    .url()
    .max(4000)
    .refine((value) => {
      const url = new URL(value);
      return (
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password
      );
    }, "Use an HTTP or HTTPS preview URL."),
  origins: z.array(z.string().url().max(4000)).max(30).optional(),
});
export type ProjectInput = z.infer<typeof projectInputSchema>;
export const defaultBreakpoints: Breakpoint[] = [
  { id: "mobile", label: "Mobile", min: 0, max: 768 },
  { id: "tablet", label: "Tablet", min: 768, max: 1100 },
  { id: "desktop", label: "Desktop", min: 1100, max: null },
];
export function validBreakpointRanges(ranges: Breakpoint[]) {
  return ranges.length === 3 &&
    new Set(ranges.map((range) => range.id)).size === 3 &&
    ranges.every((range, index) =>
      range.min === (index === 0 ? 0 : ranges[index - 1].max) &&
      (index === ranges.length - 1 ? range.max === null : range.max !== null && range.max > range.min),
    );
}

export type User = {
  id: string;
  name: string;
  email: string;
  role: "author" | "reviewer";
  scope?: { projectId: string; origin: string };
};
const styles = z
  .record(z.string().max(100), z.string().max(1500))
  .refine((v) => Object.keys(v).length <= 100, "Too many CSS properties");
export const captureSchema = z.object({
  url: z.string().url().max(4000),
  path: z.string().max(2000),
  title: z.string().max(400),
  selector: z.string().max(8000),
  fullPath: z.string().max(16000),
  element: z.string().max(400),
  text: z.string().max(2000),
  classes: z.string().max(4000),
  rect: rectSchema,
  point: pointSchema,
  viewport: z.object({
    width: z.number().int().min(1).max(20000),
    height: z.number().int().min(1).max(20000),
    dpr: z.number().positive().max(20),
    scrollX: z.number().finite(),
    scrollY: z.number().finite(),
    userAgent: z.string().max(1000),
  }),
  breakpoint: breakpointSchema,
  styles,
  parent: z
    .object({
      element: z.string().max(400),
      selector: z.string().max(8000),
      styles,
    })
    .nullable(),
  nearby: z.string().max(2000),
  pseudos: z.array(z.object({ name: z.string().max(20), styles })).max(2),
  revision: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  capturedAt: z.string().datetime(),
  source: z.string().max(1000).nullable(),
});
export type Capture = z.infer<typeof captureSchema>;
const frameSchema = z.object({
  width: z.number().int().min(1).max(20000),
  height: z.number().int().min(1).max(20000),
  scrollX: z.number().finite(),
  scrollY: z.number().finite(),
});
export const markSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["arrow", "draw", "measure", "line", "circle"]),
  points: z.array(pointSchema).min(2).max(1500),
  color: z.enum(["red", "amber", "blue"]),
  label: z.string().max(200).optional(),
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
const webUrl = z
  .string()
  .url()
  .max(4000)
  .refine((value) => {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  }, "Use an HTTP or HTTPS page URL.");
export const targetSchema = z
  .object({
    breakpoints: z
      .array(z.enum(["mobile", "tablet", "desktop"]))
      .min(1)
      .max(3),
    min: z.number().int().nonnegative().max(20000).optional(),
    max: z.number().int().positive().max(20000).optional(),
  })
  .refine(
    (v) => v.min === undefined || v.max === undefined || v.min <= v.max,
    "The end width must be at least the start width.",
  );
export const annotationSchema = z.object({
  id: z.string().uuid(),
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
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/)
    .nullable(),
  imageType: z.enum(["capture", "upload"]).optional(),
  imageFrame: z.object({ rect: rectSchema, viewport: frameSchema }).optional(),
  screenshotNote: z.string().max(400),
  createdAt: z.string().datetime(),
});
export type Annotation = z.infer<typeof annotationSchema>;
// The embedded page receives geometry only. Comment text and attachments stay in Studio.
export const replaySchema = z.object({
  breakpoints: z.array(breakpointSchema).length(3),
  annotations: z.array(annotationSchema.pick({
    id: true,
    priority: true,
    targets: true,
    marks: true,
  }).extend({
    capture: captureSchema.pick({
      path: true,
      selector: true,
      classes: true,
      rect: true,
      point: true,
      breakpoint: true,
    }).extend({
      viewport: captureSchema.shape.viewport.pick({ width: true }),
      parent: captureSchema.shape.parent.unwrap().pick({ selector: true }).extend({
        styles: z.object({ height: z.string().optional() }),
      }).nullable(),
    }),
  })).min(1).max(500),
});
export type Replay = z.infer<typeof replaySchema>;
export const batchInputSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(160),
  annotations: z.array(annotationSchema).min(1).max(50),
});
export type BatchInput = z.infer<typeof batchInputSchema>;
export type SubmissionSlot = { id: string; putUrl: string; getUrl: string; expiresAt: number };
export type StorageConnection = { user: User; project: Project; slots: SubmissionSlot[] };

export function validateBatch(input: BatchInput, project: Project, origin?: string): { status: 400 | 403; message: string } | undefined {
  if (input.projectId !== project.id)
    return { status: 403, message: "This preview session belongs to another project." };
  if (new Set(input.annotations.map(note => note.id)).size !== input.annotations.length)
    return { status: 400, message: "Annotation IDs must be unique." };
  for (const note of input.annotations) {
    const url = new URL(note.capture.url);
    if (!project.origins.includes(url.origin) || url.username || url.password || !["http:", "https:"].includes(url.protocol))
      return { status: 400, message: "The captured page is outside this project." };
    if (origin && url.origin !== origin)
      return { status: 403, message: "This preview session belongs to another origin." };
    if (note.capture.path !== url.pathname)
      return { status: 400, message: "The captured path does not match its URL." };
    if (project.baseSha && note.capture.revision !== project.baseSha)
      return { status: 400, message: "This comment belongs to an older or unknown preview revision. Choose the element again on the current preview before submitting." };
    const bp = breakpointAt(project, note.capture.viewport.width), captured = note.capture.breakpoint;
    if (captured.id !== bp.id || captured.label !== bp.label || captured.min !== bp.min || captured.max !== bp.max)
      return { status: 400, message: "The captured breakpoint does not match the project settings." };
    if (new Set(note.marks.map(mark => mark.id)).size !== note.marks.length)
      return { status: 400, message: "Markup IDs must be unique." };
  }
}

// Portable feedback is evidence only. Sending a file does not approve agent work.
export const feedbackFileLimit = 25_000_000;
export const feedbackSchema = z
  .object({
    format: z.literal("qa-studio"),
    version: z.literal(1),
    exportedAt: z.string().datetime(),
    project: z.object({
      id: z.string().min(1).max(80),
      name: z.string().min(1).max(160),
      previewUrl: webUrl,
      origins: z.array(webUrl).min(1).max(30),
      breakpoints: z.array(breakpointSchema).length(3),
    }),
    batch: batchInputSchema.extend({
      round: z.number().int().positive().optional(),
      linearIssue: linearIssueSchema.optional(),
      annotations: z
        .array(
          annotationSchema.extend({
            capture: captureSchema
              .omit({ revision: true })
              .extend({ url: webUrl }),
          }),
        )
        .min(1)
        .max(500),
    }),
  })
  .superRefine((file, ctx) => {
    if (file.batch.projectId !== file.project.id) {
      ctx.addIssue({
        code: "custom",
        path: ["batch", "projectId"],
        message: "The batch must match its project.",
      });
    }
    const ids = new Set<string>();
    file.batch.annotations.forEach((item, index) => {
      if (ids.has(item.id))
        ctx.addIssue({
          code: "custom",
          path: ["batch", "annotations", index],
          message: "Comment IDs must be unique.",
        });
      ids.add(item.id);
    });
  });
export type FeedbackFile = z.infer<typeof feedbackSchema>;
export function parseFeedback(text: string): FeedbackFile {
  if (new TextEncoder().encode(text).byteLength > feedbackFileLimit) {
    throw new Error("This feedback file is larger than 25 MB.");
  }
  return feedbackSchema.parse(JSON.parse(text));
}
export const receiptSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string(),
  title: z.string(),
  annotationIds: z.array(z.string().uuid()).min(1).max(50),
  createdAt: z.string().datetime(),
  round: z.number().int().positive().optional(),
}).strict();
export type Receipt = z.infer<typeof receiptSchema>;
export const protectedReceiptSchema = receiptSchema.pick({
  id: true,
  projectId: true,
  annotationIds: true,
}).strict();
export type ProtectedReceipt = z.infer<typeof protectedReceiptSchema>;

export type BatchStatus =
  | "submitted"
  | "approved"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "needs_attention";
export type Batch = BatchInput & {
  round?: number;
  linearIssue?: string;
  linearIssueOverride?: string;
  project: Project;
  author: User;
  status: BatchStatus;
  version: number;
  hash: string;
  createdAt: string;
  deletedAt?: string | null;
  archivedAt?: string;
  approvedBy: User | null;
  approvedAt: string | null;
  jobId: string | null;
  events: { at: string; text: string; actor: string }[];
  result: { summary: string; threadId?: string; exitCode?: number } | null;
};
export type Round = Omit<Batch, "annotations"> & {
  comments: number;
  pages: number;
  priorities: Record<Annotation["priority"], number>;
  pullRequest?: { number: number; url: string };
};
export type Config = {
  authMode: "local" | "protected" | "google" | "vercel-oauth" | "unconfigured";
  googleClientId: string | null;
  submitUrl?: string;
  authenticatedSubmitUrl?: string;
  storageSubmissions?: boolean;
  projects: Project[];
};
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
export function scopeLabel(bp: Breakpoint) {
  return `${bp.label} only (${bp.min}${
    bp.max === null ? "+ px" : ` to ${bp.max - 1}px`
  })`;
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
