import {
  annotationSchema,
  batchInputSchema,
  feedbackFileLimit,
  feedbackSchema,
  type Annotation,
  type BatchInput,
  type FeedbackFile,
  type Project,
} from "../shared/model";
import { short } from "./capture";

export type Saved = {
  version: 2;
  drafts: Annotation[];
  submitted: { id: string; title: string; count: number; at: string }[];
  pending: BatchInput | null;
  pendingStorage?: true;
};

export const emptyDrafts = (): Saved => ({
  version: 2,
  drafts: [],
  submitted: [],
  pending: null,
});

export function pageUrl() {
  const page = new URL(location.href);
  page.searchParams.delete("qaStudio");
  page.hash = "";
  return page.href;
}

function filePrefix(project: Project, includeBuild = true) {
  const scope = [location.origin, project.id, project.branch]
    .map(encodeURIComponent)
    .join(":");
  return `qa-studio:file:v1:${scope}:${
    includeBuild ? `${project.baseSha || "unknown"}:` : ""
  }`;
}

function serverPrefix(project: Project, server: string) {
  return `qa-studio:v2:${server}:${project.id}:${project.branch}:${project.baseSha}:`;
}

function roundsKey(project: Project) {
  return `qa-studio:rounds:${filePrefix(project, false)}`;
}

export type DraftStore = Pick<Storage, "getItem" | "setItem"> & {
  keys(): string[];
};

function readRounds(project: Project, store: DraftStore): FeedbackFile[] {
  const rows = JSON.parse(store.getItem(roundsKey(project)) || "[]");
  if (!Array.isArray(rows)) {
    throw new Error("Submitted rounds could not be read. Your comments are kept.");
  }
  return rows.map((value) => {
    const file = feedbackSchema.parse(value);
    if (
      file.project.id !== project.id ||
      !file.project.origins.includes(location.origin) ||
      !file.batch.round
    ) {
      throw new Error("Submitted rounds do not match this preview. Your comments are kept.");
    }
    return file;
  });
}

function archivedSnapshots(rounds: FeedbackFile[]) {
  return new Set(rounds.flatMap((round) =>
    round.batch.annotations.map((item) => JSON.stringify(item)),
  ));
}

function unsubmitted(items: Annotation[], archived: Set<string>) {
  return items.filter((item) => !archived.has(JSON.stringify(item)));
}

function sameSnapshot(a: Annotation | undefined, b: Annotation | undefined) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function validSaved(saved: Saved) {
  return saved.version === 2 &&
    Array.isArray(saved.drafts) &&
    Array.isArray(saved.submitted) &&
    saved.drafts.every((item) => annotationSchema.safeParse(item).success) &&
    (!saved.pending || batchInputSchema.safeParse(saved.pending).success);
}

function readSaved(raw: string | null): Saved {
  const saved = raw ? JSON.parse(raw) : emptyDrafts();
  if (!saved || typeof saved !== "object" || !validSaved(saved)) {
    throw new Error(
      "Saved comments could not be read. They are preserved. Export is paused so none are silently left out.",
    );
  }
  return saved;
}

export async function copyJson(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function nextRound(rounds: FeedbackFile[]) {
  return Math.max(0, ...rounds.map((round) => round.batch.round || 0)) + 1;
}

type FileSubmission =
  | { kind: "stale" }
  | { kind: "needs-copy"; file: FeedbackFile }
  | { kind: "archived"; rounds: FeedbackFile[] }
  | { kind: "saved"; saved: Saved; round: number };

export class DraftPersistence {
  private key = "";
  private base = emptyDrafts();
  private readable = true;

  constructor(
    private readonly fileMode: boolean,
    private readonly server: string,
    private readonly store: DraftStore = {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
      keys: () => Object.keys(localStorage),
    },
  ) {}

  loadFile(project: Project) {
    this.open(project);
    let raw: string | null;
    let keys: string[];
    try {
      raw = this.store.getItem(this.key);
      keys = this.store.keys();
      this.readable = true;
    } catch {
      this.readable = false;
      return null;
    }
    const saved = readSaved(raw);
    const rounds = readRounds(project, this.store);
    const current = this.restoreFile(saved, rounds);
    const olderBuild = keys.some((key) =>
      key.startsWith(filePrefix(project, false)) && !key.startsWith(filePrefix(project)),
    );
    return { saved: current, rounds, olderBuild };
  }

  loadConnected(project: Project) {
    this.open(project);
    const raw = this.store.getItem(this.key);
    const saved = raw ? JSON.parse(raw) : emptyDrafts();
    if (!validSaved(saved)) {
      throw new Error(
        "Saved drafts could not be read. They have been preserved. Contact your project owner before replacing them.",
      );
    }
    return saved as Saved;
  }

  hasOlderConnectedDrafts(project: Project) {
    const page = pageUrl();
    const prefix = `qa-studio:v2:${this.server}:${project.id}:${project.branch}:`;
    return this.store.keys().some((key) => {
      if (key === this.key || !key.startsWith(prefix) || !key.endsWith(`:${page}`)) {
        return false;
      }
      try {
        const prior = JSON.parse(this.store.getItem(key) || "null");
        return Boolean(prior?.drafts?.length || prior?.pending);
      } catch {
        return true;
      }
    });
  }

  syncFile(project: Project, changedKey: string, current: Saved) {
    if (
      (!changedKey.startsWith(filePrefix(project)) && changedKey !== roundsKey(project)) ||
      JSON.stringify(current.drafts) !== JSON.stringify(this.base.drafts)
    ) return;

    const saved = readSaved(this.store.getItem(this.key));
    const rounds = readRounds(project, this.store);
    return { saved: this.restoreFile(saved, rounds), rounds };
  }

  save(next: Saved, project: Project | null, update: (saved: Saved) => void) {
    if (this.fileMode && this.readable) {
      const disk = readSaved(this.store.getItem(this.key));
      const archived = archivedSnapshots(project ? readRounds(project, this.store) : []);
      next = this.mergeDrafts(next, disk, archived);
    }

    // Keep the in-memory edit available for export if the browser rejects the write.
    update(next);
    try {
      this.store.setItem(this.key, JSON.stringify(next));
      this.base = structuredClone(next);
    } catch {
      throw new Error(this.fileMode
        ? "Browser storage is full or unavailable. Keep this page open and export your comments before leaving."
        : "Browser storage is full or unavailable. Keep this page open. Submission pauses until the batch can be saved.");
    }
  }

  collect(project: Project, current: Saved, onUnavailable: () => void) {
    const annotations = new Map<string, Annotation>();
    const archived = archivedSnapshots(this.fileMode ? readRounds(project, this.store) : []);
    const add = (item: Annotation) => {
      if (archived.has(JSON.stringify(item))) return;
      if (
        new URL(item.capture.url).origin !== location.origin ||
        (item.capture.revision || "") !== project.baseSha
      ) {
        throw new Error(
          "A saved comment does not match this preview build. It is preserved. Export is paused so builds are not mixed.",
        );
      }
      const prior = annotations.get(item.id);
      if (prior && !sameSnapshot(prior, item)) {
        throw new Error(
          "Two saved comments share an ID but contain different feedback. Both are preserved. Export is paused until this is resolved.",
        );
      }
      annotations.set(item.id, item);
    };

    current.drafts.forEach(add);
    if (!this.readable) return [...annotations.values()];

    let keys: string[];
    try {
      keys = this.store.keys();
    } catch {
      this.readable = false;
      onUnavailable();
      return [...annotations.values()];
    }

    const prefix = this.prefix(project);
    for (const key of keys) {
      if (!key.startsWith(prefix)) continue;
      const saved = readSaved(this.store.getItem(key));
      if (!this.fileMode && saved.pending && saved.pending.id !== current.pending?.id) {
        throw new Error(
          "A round is awaiting confirmation on another page. Retry that submission before starting another round.",
        );
      }
      saved.drafts.forEach(add);
    }
    return [...annotations.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  submitFile(project: Project, opts: {
    current: () => Saved;
    copiedFile?: FeedbackFile;
    onUnavailable: () => void;
    update: (result: FileSubmission) => void;
  }): Promise<void> {
    const key = roundsKey(project);
    return navigator.locks.request(key, async () => {
      const file = opts.copiedFile
        ? structuredClone(opts.copiedFile)
        : this.makeFile(project, opts.current(), opts.onUnavailable);
      const archived = readRounds(project, this.store);
      if (
        file.batch.round !== nextRound(archived) ||
        unsubmitted(file.batch.annotations, archivedSnapshots(archived)).length !== file.batch.annotations.length
      ) {
        opts.update({ kind: "stale" });
        return;
      }
      if (!opts.copiedFile && !await copyJson(JSON.stringify(file, null, 2))) {
        opts.update({ kind: "needs-copy", file });
        return;
      }
      const rounds = [file, ...archived];
      // Archive the exact snapshots before clearing drafts, without rewriting other pages.
      try {
        this.store.setItem(key, JSON.stringify(rounds));
      } catch {
        throw new Error("The round could not be saved. Your comments are kept. Free browser storage and try again.");
      }
      opts.update({ kind: "archived", rounds });
      const saved = readSaved(this.store.getItem(this.key));
      // Update both snapshots before release lets another tab act on this round.
      opts.update({ kind: "saved", saved: this.restoreFile(saved, rounds), round: file.batch.round });
    });
  }

  clearSubmittedPages(project: Project, submitted: Annotation[]) {
    const prefix = this.prefix(project);
    for (const key of this.store.keys()) {
      if (key === this.key || !key.startsWith(prefix)) continue;
      const page = readSaved(this.store.getItem(key));
      page.drafts = page.drafts.filter((item) =>
        !submitted.some((sent) => item.id === sent.id && sameSnapshot(item, sent)),
      );
      this.store.setItem(key, JSON.stringify(page));
    }
  }

  private open(project: Project) {
    this.key = this.prefix(project) + pageUrl();
  }

  private prefix(project: Project) {
    return this.fileMode ? filePrefix(project) : serverPrefix(project, this.server);
  }

  private restoreFile(saved: Saved, rounds: FeedbackFile[]) {
    saved.drafts = unsubmitted(saved.drafts, archivedSnapshots(rounds));
    this.base = structuredClone(saved);
    return saved;
  }

  private mergeDrafts(next: Saved, disk: Saved, archived: Set<string>) {
    const before = new Map(this.base.drafts.map((item) => [item.id, item]));
    const after = new Map(next.drafts.map((item) => [item.id, item]));
    const merged = new Map(unsubmitted(disk.drafts, archived).map((item) => [item.id, item]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const prior = before.get(id);
      const updated = after.get(id);
      if (sameSnapshot(prior, updated)) continue;

      // An edit can start the next round unless another tab saved a newer draft.
      const base = prior && !archived.has(JSON.stringify(prior)) ? prior : undefined;
      if (!sameSnapshot(merged.get(id), base) && !sameSnapshot(merged.get(id), updated)) {
        throw new Error(
          "This comment changed in another tab. Your edit is kept here. Reload and review the saved comment before replacing it.",
        );
      }
      if (updated) merged.set(id, updated);
      else merged.delete(id);
    }
    return { ...next, drafts: [...merged.values()] };
  }

  private makeFile(project: Project, current: Saved, onUnavailable: () => void) {
    const annotations = this.collect(project, current, onUnavailable);
    if (!annotations.length) throw new Error("Save a comment before submitting");
    const draft: FeedbackFile = {
      format: "qa-studio",
      version: 1,
      exportedAt: new Date().toISOString(),
      project: structuredClone(project),
      batch: {
        id: crypto.randomUUID(),
        projectId: project.id,
        title: short(`${project.name} feedback`, 160),
        round: nextRound(readRounds(project, this.store)),
        annotations: structuredClone(annotations),
      },
    };
    const parsed = feedbackSchema.safeParse(draft);
    if (!parsed.success) {
      throw new Error(
        `This export is not ready: ${parsed.error.issues[0]?.message || "Check the comments."} Your drafts are kept.`,
      );
    }
    const text = JSON.stringify(parsed.data, null, 2);
    if (new TextEncoder().encode(text).byteLength > feedbackFileLimit) {
      throw new Error(
        "This export exceeds 25 MB. Remove some attached images or comments, then copy again. Your drafts are kept.",
      );
    }
    return parsed.data;
  }
}
