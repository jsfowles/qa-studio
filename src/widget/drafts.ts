import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  annotationSchema,
  drawingTools,
  feedbackFileLimit,
  feedbackSchema,
  roundRequestLimit,
  targetsOf,
  type Annotation,
  type FeedbackFile,
  type Project,
} from "./model";
import { capturePageUrl, short } from "./capture";
import { roundPrompt } from "./round-prompt";

const sameSnapshot = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const readSaved = (raw: string | null): Annotation[] => {
  if (!raw) return [];
  const saved = JSON.parse(raw);
  if (
    !saved || saved.version !== 2 || !Array.isArray(saved.drafts)
  ) {
    throw new Error("Saved comments could not be read. Your drafts are kept.");
  }

  // Markup made with tools the widget no longer has is dropped; the comment stays.
  const drafts: unknown[] = saved.drafts.map((item: unknown) => {
    if (!item || typeof item !== "object" || !("marks" in item) || !Array.isArray(item.marks)) {
      return item;
    }
    return { ...item, marks: item.marks.filter((mark) => (drawingTools as readonly string[]).includes(mark?.kind)) };
  });
  if (!drafts.every((item): item is Annotation => annotationSchema.safeParse(item).success)) {
    throw new Error("Saved comments could not be read. Your drafts are kept.");
  }
  return drafts;
};

type DraftStoreOptions = {
  /** Where drafts are kept. Null when the browser refuses access. */
  storage: Storage | null;
  origin: string;
  /** The page whose drafts this store edits: its origin and path. */
  page: string;
  projectId?: string;
};

/** One page's drafts, kept in step with the other tabs and pages of the same preview. */
export class DraftStore {
  private storage: Storage | null;
  private readonly origin: string;
  private readonly prefix: string;
  private readonly key: string;
  private base: Annotation[] = [];

  constructor({ storage, origin, page, projectId }: DraftStoreOptions) {
    this.storage = storage;
    this.origin = origin;
    // The stored key format. Changing any part of it would orphan every saved draft.
    this.prefix = `qa-studio:file:v1:${encodeURIComponent(origin)}:${encodeURIComponent(projectId || "page-feedback")}::unknown:`;
    this.key = this.prefix + page;
  }

  private read(key = this.key) {
    return readSaved(this.storage!.getItem(key));
  }

  private keys() {
    const storage = this.storage!;
    return Array.from({ length: storage.length }, (_, index) => storage.key(index)!).filter((key) =>
      key.startsWith(this.prefix),
    );
  }

  load() {
    if (!this.storage) return null;
    let raw: string | null;
    try {
      this.adoptQueryPages();
      raw = this.storage.getItem(this.key);
    } catch {
      this.storage = null;
      return null;
    }
    return this.restore(readSaved(raw));
  }

  // Drafts used to be kept per URL, query string included. A page is now its path, so those move here.
  private adoptQueryPages() {
    const page = this.key.slice(this.prefix.length);
    const older = this.keys().filter((key) => key !== this.key && key.slice(this.prefix.length).split("?")[0] === page);
    if (!older.length) return;
    try {
      const drafts = new Map(this.read().map((item) => [item.id, item]));
      for (const key of older) {
        for (const item of this.read(key)) if (!drafts.has(item.id)) drafts.set(item.id, item);
      }
      this.storage!.setItem(this.key, JSON.stringify({ version: 2, drafts: [...drafts.values()] }));
      for (const key of older) this.storage!.removeItem(key);
    } catch {
      /* They stay where they were and are still sent with the round. */
    }
  }

  /** Whether everything shown on this page is also on disk, so leaving the page loses nothing. */
  isPersisted(current: Annotation[]) {
    if (!this.storage) return false;
    try {
      const disk = new Map(this.read().map((item) => [item.id, item]));
      return current.every((item) => sameSnapshot(disk.get(item.id), item));
    } catch {
      return false;
    }
  }

  sync(changedKey: string, current: Annotation[]) {
    if (!this.storage || !changedKey.startsWith(this.prefix) || !sameSnapshot(current, this.base)) return;
    return this.restore(this.read());
  }

  save(next: Annotation[], update: (saved: Annotation[]) => void) {
    if (!this.storage) {
      update(next);
      return;
    }
    const merged = this.mergeDrafts(next, this.read());
    update(merged);
    try {
      this.storage.setItem(this.key, JSON.stringify({ version: 2, drafts: merged }));
      this.base = structuredClone(merged);
    } catch {
      throw new Error("Browser storage is full or unavailable. Keep this page open and copy your comments before leaving.");
    }
  }

  /**
   * Every draft on this preview, across its pages, oldest first.
   * A strict collect refuses drafts that should not be sent; a lenient one lists what it can.
   */
  collect(current: Annotation[], onUnavailable: () => void, strict = true) {
    const annotations = new Map<string, Annotation>();
    const add = (item: Annotation) => {
      if (new URL(item.capture.url).origin !== this.origin) {
        if (!strict) return;
        throw new Error("A saved comment belongs to another website. Your drafts are kept.");
      }
      const prior = annotations.get(item.id);
      if (prior && !sameSnapshot(prior, item)) {
        if (!strict) return;
        throw new Error(
          "Two saved comments share an ID but contain different feedback. Both are preserved. Export is paused until this is resolved.",
        );
      }
      annotations.set(item.id, item);
    };

    if (!this.storage) return current;

    let keys: string[] = [];
    try {
      keys = this.keys();
    } catch {
      this.storage = null;
      onUnavailable();
      return current;
    }

    this.mergeDrafts(current, this.read()).forEach(add);
    for (const key of keys) {
      if (key !== this.key) this.read(key).forEach(add);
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

  private prepareRound(project: Project, current: Annotation[], onUnavailable: () => void) {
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
    return { file: parsed.data, annotations };
  }

  exportJson(project: Project, current: Annotation[], onUnavailable: () => void) {
    const { file: round } = this.prepareRound(project, current, onUnavailable);
    const { batch, ...header } = round;
    const prompt = roundPrompt(round);
    const file = { ...header, prompt, batch };
    const text = JSON.stringify(file, null, 2);
    if (new TextEncoder().encode(text).byteLength > feedbackFileLimit) {
      throw new Error(
        "This export exceeds 25 MB. Remove some attached images or comments, then copy again. Your drafts are kept.",
      );
    }
    return text;
  }

  prepareSubmission(project: Project, current: Annotation[], onUnavailable: () => void) {
    const { file, annotations } = this.prepareRound(project, current, onUnavailable);
    // Each image is uploaded separately. Keep the original snapshots for uploads and draft cleanup.
    const batch = { ...file.batch, annotations: file.batch.annotations.map(item => ({ ...item, screenshot: null })) };
    const body = JSON.stringify({ ...file, batch });
    if (new Blob([body]).size > roundRequestLimit) throw new Error("This round is too large to send. Copy JSON instead.");
    return { body, annotations };
  }

  /** Forgets the drafts a round carried, on every page of this preview. */
  finishRound(current: Annotation[], submitted: Annotation[]) {
    const sent = new Map(submitted.map(item => [item.id, item]));
    const remaining = (items: Annotation[]) => items.filter(item => !sameSnapshot(sent.get(item.id), item));
    if (!this.storage) return remaining(current);

    for (const key of this.keys()) {
      const saved = this.read(key);
      const next = remaining(saved);
      if (next.length !== saved.length) {
        this.storage.setItem(key, JSON.stringify({ version: 2, drafts: next }));
      }
    }
    const disk = this.read();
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
  const [disk] = useState(() => {
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      /* Comments stay in this tab. */
    }
    return new DraftStore({ storage, origin: location.origin, page: capturePageUrl(), projectId });
  });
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
    const round = disk.collect(saved, storageUnavailable, false);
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
    disk.prepareSubmission(project, latest.current, storageUnavailable);

  const prepareExport = (project: Project) => disk.exportJson(project, latest.current, storageUnavailable);

  const finishRound = (submitted: Annotation[]) => {
    setRemoved(null);
    refresh(disk.finishRound(latest.current, submitted));
  };

  const isPersisted = () => disk.isPersisted(latest.current);

  return { drafts, roundDrafts, removed, load, save, remove, undo, prepareExport, prepareSubmission, finishRound, isPersisted };
};
