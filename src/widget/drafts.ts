import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  annotationSchema,
  feedbackFileLimit,
  feedbackSchema,
  priorityNames,
  scopeLabel,
  targetLabel,
  targetsOf,
  type Annotation,
  type FeedbackFile,
  type Mark,
  type Point,
  type Project,
} from "./model";
import { reviewPreview } from "./preview-review";
import { short } from "./capture";

export const pageUrl = () => {
  const page = new URL(location.href);
  page.searchParams.delete("qaStudio");
  page.hash = "";
  return page.href;
};

const filePrefix = (project: string) =>
  `qa-studio:file:v1:${encodeURIComponent(location.origin)}:${encodeURIComponent(project)}::unknown:`;

const sameSnapshot = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const readSaved = (raw: string | null): Annotation[] => {
  if (!raw) return [];
  const saved = JSON.parse(raw);
  if (
    !saved || saved.version !== 2 || !Array.isArray(saved.drafts)
  ) {
    throw new Error("Saved comments could not be read. Your drafts are kept.");
  }

  // Retire measurements from existing drafts while keeping the comments.
  const drafts: unknown[] = saved.drafts.map((item: unknown) => {
    if (!item || typeof item !== "object" || !("marks" in item) || !Array.isArray(item.marks)) {
      return item;
    }
    return { ...item, marks: item.marks.filter((mark) => mark?.kind !== "measure") };
  });
  if (!drafts.every((item): item is Annotation => annotationSchema.safeParse(item).success)) {
    throw new Error("Saved comments could not be read. Your drafts are kept.");
  }
  return drafts;
};

export const copyJson = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

class DraftPersistence {
  private prefix: string;
  constructor(projectId?: string) {
    // Preserve the original preview’s saved drafts when moving to a project tag.
    const legacy = projectId === "mangomint/mt-www" && location.origin === reviewPreview.origin;
    this.prefix = filePrefix(legacy ? "page-feedback" : projectId || "page-feedback");
  }
  private key = "";
  private base: Annotation[] = [];
  private readable = true;

  load() {
    this.key = this.prefix + pageUrl();
    let raw: string | null;
    try {
      raw = localStorage.getItem(this.key);
    } catch {
      this.readable = false;
      return null;
    }
    return this.restore(readSaved(raw));
  }

  isPersisted(current: Annotation[]) {
    if (!this.readable) return false;
    try {
      return sameSnapshot(current, readSaved(localStorage.getItem(this.key)));
    } catch {
      return false;
    }
  }

  sync(changedKey: string, current: Annotation[]) {
    if (!changedKey.startsWith(this.prefix) || !sameSnapshot(current, this.base)) return;
    return this.restore(readSaved(localStorage.getItem(this.key)));
  }

  save(next: Annotation[], update: (saved: Annotation[]) => void) {
    if (!this.readable) {
      update(next);
      return;
    }
    const disk = readSaved(localStorage.getItem(this.key));
    const merged = this.mergeDrafts(next, disk);
    update(merged);
    try {
      localStorage.setItem(this.key, JSON.stringify({ version: 2, drafts: merged }));
      this.base = structuredClone(merged);
    } catch {
      throw new Error("Browser storage is full or unavailable. Keep this page open and copy your comments before leaving.");
    }
  }

  collect(current: Annotation[], onUnavailable: () => void) {
    const annotations = new Map<string, Annotation>();
    const add = (item: Annotation) => {
      if (new URL(item.capture.url).origin !== location.origin) {
        throw new Error("A saved comment belongs to another website. Your drafts are kept.");
      }
      const prior = annotations.get(item.id);
      if (prior && !sameSnapshot(prior, item)) {
        throw new Error(
          "Two saved comments share an ID but contain different feedback. Both are preserved. Export is paused until this is resolved.",
        );
      }
      annotations.set(item.id, item);
    };

    if (!this.readable) return current;

    let keys: string[] = [];
    try {
      keys = Object.keys(localStorage);
    } catch {
      this.readable = false;
      onUnavailable();
      return current;
    }

    const disk = readSaved(localStorage.getItem(this.key));
    this.mergeDrafts(current, disk).forEach(add);
    const prefix = this.prefix;
    for (const key of keys) {
      if (!key.startsWith(prefix) || key === this.key) continue;
      const saved = readSaved(localStorage.getItem(key));
      saved.forEach(add);
    }
    return [...annotations.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private restore(saved: Annotation[]) {
    this.base = structuredClone(saved);
    return saved;
  }

  private mergeDrafts(next: Annotation[], disk: Annotation[]) {
    const before = new Map(this.base.map((item) => [item.id, item]));
    const after = new Map(next.map((item) => [item.id, item]));
    const merged = new Map(disk.map((item) => [item.id, item]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const prior = before.get(id);
      const updated = after.get(id);
      if (sameSnapshot(prior, updated)) continue;

      if (!sameSnapshot(merged.get(id), prior) && !sameSnapshot(merged.get(id), updated)) {
        throw new Error(
          "This comment changed in another tab. Your edit is kept here. Reload and review the saved comment before replacing it.",
        );
      }
      if (updated) merged.set(id, updated);
      else merged.delete(id);
    }
    return [...merged.values()];
  }

  exportJson(project: Project, current: Annotation[], onUnavailable: () => void) {
    const annotations = this.collect(current, onUnavailable);
    if (!annotations.length) throw new Error("Save a comment before exporting.");
    const draft: FeedbackFile = {
      format: "qa-studio",
      version: 1,
      exportedAt: new Date().toISOString(),
      project,
      batch: {
        id: crypto.randomUUID(),
        projectId: project.id,
        title: short(`${project.name} feedback`, 160),
        annotations,
      },
    };
    const parsed = feedbackSchema.safeParse(draft);
    if (!parsed.success) {
      throw new Error(
        `This export is not ready: ${parsed.error.issues[0]?.message || "Check the comments."} Your drafts are kept.`,
      );
    }
    const { batch, ...header } = parsed.data;
    const prompt = roundPrompt(batch.annotations);
    const text = JSON.stringify({ ...header, prompt, batch }, null, 2);
    if (new TextEncoder().encode(text).byteLength > feedbackFileLimit) {
      throw new Error(
        "This export exceeds 25 MB. Remove some attached images or comments, then copy again. Your drafts are kept.",
      );
    }
    return { text, annotations };
  }

  finishRound(current: Annotation[], submitted: Annotation[]) {
    const sent = new Map(submitted.map(item => [item.id, item]));
    const remaining = (items: Annotation[]) => items.filter(item => !sameSnapshot(sent.get(item.id), item));
    if (!this.readable) return remaining(current);

    const keys = Object.keys(localStorage).filter(key => key.startsWith(this.prefix));
    for (const key of keys) {
      const saved = readSaved(localStorage.getItem(key));
      const next = remaining(saved);
      if (next.length !== saved.length) {
        localStorage.setItem(key, JSON.stringify({ version: 2, drafts: next }));
      }
    }
    const disk = readSaved(localStorage.getItem(this.key));
    this.base = remaining(this.base);
    const merged = this.mergeDrafts(remaining(current), disk);
    this.base = structuredClone(disk);
    return merged;
  }
}

type DraftOptions = {
  projectId?: string;
  syncEnabled: boolean;
  onError: (error: unknown) => void;
  onStatus: (message: string) => void;
  onSyncError: () => void;
};

export const useDrafts = ({ projectId, syncEnabled, onError, onStatus, onSyncError }: DraftOptions) => {
  const [disk] = useState(() => new DraftPersistence(projectId));
  const [drafts, setDrafts] = useState<Annotation[]>([]);
  const latest = useRef(drafts);
  const [roundDrafts, setRoundDrafts] = useState<Annotation[]>([]);
  const [removed, setRemoved] = useState<Annotation | null>(null);

  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), 8000);
    return () => window.clearTimeout(timer);
  }, [removed]);

  const publish = (saved: Annotation[]) => {
    latest.current = saved;
    setDrafts(saved);
  };

  const storageUnavailable = () => {
    onStatus("Only comments in this tab are available. Browser storage cannot be read. Export before leaving.");
  };

  const refresh = (saved: Annotation[]) => {
    publish(saved);
    const round = disk.collect(saved, storageUnavailable);
    setRoundDrafts(round);
    return round;
  };

  const load = () => {
    const saved = disk.load();
    if (saved) refresh(saved);
    return Boolean(saved);
  };

  const sync = useEffectEvent((event: StorageEvent) => {
    if (!syncEnabled || !event.key) return;
    try {
      const saved = disk.sync(event.key, latest.current);
      if (!saved) return;
      refresh(saved);
      onStatus("Saved comments changed in another tab.");
    } catch (error) {
      onError(error);
      onSyncError();
    }
  });

  useEffect(() => {
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  const write = (drafts: Annotation[], keepOnFailure?: Annotation) => {
    try {
      disk.save(drafts, publish);
    } catch (error) {
      const current = latest.current;
      // Retain unsaved additions and edits for export, but roll back a failed deletion.
      if (keepOnFailure && !current.some((item) => item.id === keepOnFailure.id)) {
        publish([...current, keepOnFailure]);
      }
      try { refresh(latest.current); } catch { /* Keep the last readable round. */ }
      onError(error);
      return null;
    }
    try {
      return refresh(latest.current);
    } catch (error) {
      onError(error);
      return latest.current;
    }
  };

  const save = (edit: Annotation, project: Project | null) => {
    const parsed = annotationSchema.safeParse(edit);
    if (!parsed.success) {
      onError(new Error(parsed.error.issues[0]?.message || "Check this comment before saving."));
      return false;
    }
    const targets = targetsOf(parsed.data);
    if (project && !project.breakpoints.some((bp) =>
      targets.breakpoints.includes(bp.id) &&
      (targets.max === undefined || targets.max >= bp.min) &&
      (targets.min === undefined || bp.max === null || targets.min < bp.max)
    )) {
      onError(new Error("Choose a breakpoint that includes this width range."));
      return false;
    }
    const current = latest.current;
    return Boolean(write(current.some((item) => item.id === edit.id)
      ? current.map((item) => item.id === edit.id ? parsed.data : item)
      : [...current, parsed.data]));
  };

  const remove = (id: string) => {
    const current = latest.current;
    const item = current.find((draft) => draft.id === id);
    if (!item) return null;
    const round = write(current.filter((draft) => draft.id !== id), item);
    if (!round) return null;
    setRemoved(item);
    return { hasDrafts: round.length > 0 };
  };

  const undo = () => {
    if (!removed || !write([
      ...latest.current.filter((item) => item.id !== removed.id),
      removed,
    ])) return null;
    setRemoved(null);
    return removed;
  };

  const prepareSubmission = (project: Project) =>
    disk.exportJson(project, latest.current, storageUnavailable);

  const prepareExport = (project: Project) => prepareSubmission(project).text;

  const finishRound = (submitted: Annotation[]) => {
    setRemoved(null);
    refresh(disk.finishRound(latest.current, submitted));
  };

  const isPersisted = () => disk.isPersisted(latest.current);
  return { drafts, roundDrafts, removed, load, save, remove, undo, prepareExport, prepareSubmission, finishRound, isPersisted };
};

const px = (value: number) => `${Math.round(value * 100) / 100}px`;

type Frame = Annotation["capture"]["viewport"];

const frameText = ({ width, height, scrollX, scrollY }: Frame) =>
  `${width} × ${height} CSS px, scroll x=${px(scrollX)}, y=${px(scrollY)}`;

const pointText = ({ x, y }: Point) => `(${px(x)}, ${px(y)})`;

const promptMarkup = (mark: Mark, viewport: Frame) => {
  const anchors = mark.anchors?.map(({ selector }) => selector).join(" → ");
  const geometry = mark.kind === "draw"
    ? "See the annotations in this JSON for the full drawing path."
    : `Document endpoints: ${pointText(mark.points[0])} → ${pointText(mark.points[mark.points.length - 1])}.`;
  return `Markup: ${mark.kind} at ${frameText(mark.frame ?? viewport)}. ${geometry}${anchors ? ` Anchors: ${anchors}` : ""}`;
};

const promptComment = (item: Annotation, index: number) => {
  const { capture, comment, priority } = item;
  return [
    `### Comment ${index}`,
    `> ${comment.replaceAll("\n", "\n> ")}`,
    "",
    `Page: ${capture.url}`,
    `Priority: ${priorityNames[priority]} · Scope: ${item.targets ? targetLabel(item) : scopeLabel(capture.breakpoint)}`,
    ...(capture.element ? [`Element: ${capture.element.replace(/\s+/g, " ").trim()}`] : []),
    `Selector: ${capture.selector}`,
    ...(capture.classes ? [`Classes: ${capture.classes}`] : []),
    `Captured on ${capture.breakpoint.label} at ${frameText(capture.viewport)}`,
    ...(item.video ? [`Recording: ${item.video}`] : []),
    ...(item.screenshot ? ["Saved image: See the matching annotation in this JSON."] : []),
    ...item.marks.map((mark) => promptMarkup(mark, capture.viewport)),
  ].join("\n");
};

const roundPrompt = (annotations: Annotation[]) =>
  [
    "# QA feedback",
    "",
    "Use each comment’s page, viewport, and captured evidence to locate the affected area. Flag comments with unclear targets.",
    "",
    "## Comments",
    "",
    annotations.map((item, index) => promptComment(item, index + 1)).join("\n\n"),
  ].join("\n");
