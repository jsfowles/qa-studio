import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  readdir,
  rename,
  link,
  stat,
  unlink,
} from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import {
  defaultBreakpoints,
  batchInputSchema,
  batchLimit,
  validateBatch,
  linearIssueKey as issueKey,
  type Batch,
  type BatchInput,
  type Round,
  type Project,
  type ProjectInput,
  type User,
  type SubmissionSlot,
  type StorageConnection,
} from "../shared/model.js";
import { batchHash, digest, StoreError, type Store } from "./store.js";

export type RoundStore = Pick<
  Store,
  "replay" | "submit" | "list" | "get" | "approve" | "remove" | "restore"
> & {
  projects(seeds?: Project[]): Promise<Project[]>;
  createProject(input: ProjectInput, user: User): Promise<Project>;
  updateProject(id: string, input: ProjectInput, user: User): Promise<Project>;
  withProjectArchives(projects: Project[]): Promise<Project[]>;
  setProjectArchived(project: Project, archived: boolean, user: User, now: number): Promise<Project>;
  setLinearIssue(id: string, issue: string, user: User): Promise<Batch>;
};
type File = { text: string; etag: string };
type Entry = { key: string; uploadedAt: number };
export type Files = {
  read(key: string): Promise<File | null>;
  write(key: string, text: string, etag: string | null): Promise<boolean>;
  list(prefix: string): Promise<Entry[]>;
  sign?(key: string, expiresAt: number): Promise<Pick<SubmissionSlot, "putUrl" | "getUrl">>;
};

// Atomic local files mirror the hosted store. This folder is not served by Vite.
export function localFiles(dir: string): Files {
  const root = resolve(dir),
    locks = new Map<string, Promise<unknown>>();
  function path(key: string) {
    const p = resolve(root, key);
    if (!p.startsWith(root + sep)) throw new Error("Invalid storage path.");
    return p;
  }
  const files: Files = {
    async read(key) {
      try {
        const text = await readFile(path(key), "utf8");
        return { text, etag: createHash("sha256").update(text).digest("hex") };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
    },
    async write(key, text, etag) {
      const prior = locks.get(key) || Promise.resolve();
      const task = prior
        .catch(() => {})
        .then(async () => {
          const current = await files.read(key);
          if ((current?.etag || null) !== etag) return false;
          const dest = path(key),
            temp = dest + "." + randomUUID() + ".tmp";
          await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
          await writeFile(temp, text, { mode: 0o600, flag: "wx" });
          try {
            if (etag === null) {
              try {
                await link(temp, dest);
              } catch (e) {
                if ((e as NodeJS.ErrnoException).code === "EEXIST")
                  return false;
                throw e;
              }
            } else await rename(temp, dest);
            return true;
          } finally {
            await unlink(temp).catch(() => {});
          }
        });
      locks.set(key, task);
      try {
        return await task;
      } finally {
        if (locks.get(key) === task) locks.delete(key);
      }
    },
    async list(prefix) {
      try {
        const folder = path(prefix);
        const names = await readdir(folder, { recursive: true });
        const keys = names
          .map((n) => n.split(sep).join("/"))
          .filter((n) => n.endsWith(".json"))
          .map((name) => prefix + name);
        return await Promise.all(keys.map(async key => ({ key, uploadedAt: (await stat(path(key))).mtimeMs })));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw e;
      }
    },
  };
  return files;
}
export async function blobFiles(token: string): Promise<Files> {
  const blob = await import("@vercel/blob");
  return {
    async read(key) {
      const file = await blob.get(key, {
        access: "private",
        token,
        useCache: false,
      });
      if (!file) return null;
      if (file.statusCode !== 200)
        throw new Error("Storage did not return the file.");
      return {
        text: await new Response(file.stream).text(),
        etag: file.blob.etag,
      };
    },
    async write(key, text, etag) {
      try {
        await blob.put(key, text, {
          access: "private",
          token,
          addRandomSuffix: false,
          contentType: "application/json",
          ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
        });
        return true;
      } catch (e) {
        if (e instanceof blob.BlobPreconditionFailedError) return false;
        if (
          etag === null &&
          (await blob.get(key, { access: "private", token, useCache: false }))
        )
          return false;
        throw e;
      }
    },
    async list(prefix) {
      const keys: Entry[] = [];
      let cursor: string | undefined;
      do {
        const page = await blob.list({ token, prefix, cursor, limit: 1000 });
        keys.push(...page.blobs.map((b) => ({ key: b.pathname, uploadedAt: b.uploadedAt.getTime() })));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return keys;
    },
    async sign(pathname, validUntil) {
      const limits = { allowedContentTypes: ["application/json"], maximumSizeInBytes: batchLimit };
      const scope = { pathname, validUntil, access: "private" as const };
      const signed = await blob.issueSignedToken({ token, pathname, validUntil, operations: ["put", "get"], ...limits });
      const [put, get] = await Promise.all([
        blob.presignUrl(signed, { ...scope, ...limits, operation: "put", allowOverwrite: false, addRandomSuffix: false }),
        blob.presignUrl(signed, { ...scope, operation: "get", useCache: false }),
      ]);
      return { putUrl: put.presignedUrl, getUrl: get.presignedUrl };
    },
  };
}
export type PullMatch = { number: number; url: string; mergedAt: string | null };
type RoundLink = { repoName: string; issue: string; pull: PullMatch | null; restoredPull?: string };
type ProjectDoc = {
  project: Project;
  rounds: string[];
  storage?: boolean;
  rejected?: string[];
  links?: Record<string, RoundLink>;
};
function issueRef(url?: string) {
  const key = issueKey(url);
  return key && url ? new URL(url).pathname.split("/")[1].toLowerCase() + "/" + key : "";
}
function archivedAt(link: RoundLink, row: Pick<Batch, "createdAt">) {
  return link.pull?.url !== link.restoredPull && link.pull?.mergedAt && Date.parse(row.createdAt) <= Date.parse(link.pull.mergedAt)
    ? link.pull.mergedAt : undefined;
}
type Reservation = { user: User; project: Project; issuedAt: number };
const slotKey = (id: string) => `submission-slots/${id}.json`;
const uploadPrefix = (projectId: string) => `submitted/${digest(projectId)}/`;
const uploadKey = (projectId: string, id: string) => uploadPrefix(projectId) + id + ".json";
type Approval = { by: User; at: string; hash: string; version: number };
const projectKey = (id: string) => `projects/${encodeURIComponent(id)}.json`;
const projectArchivesKey = "project-archives.json";
type ProjectArchive = [id: string, archivedAt: string];
const roundKey = (id: string) => `rounds/${id}.json`;
const approvalKey = (id: string) => `approvals/${id}.json`;
const linearIssueKey = (id: string) => `linear-issues/${id}.json`;
const removalKey = (id: string) => `deleted/${id}.json`;
type Removal = { deletedAt: string | null; at: string; by: User };
export function summarize({annotations, ...batch}: Batch): Round {
  const priorities = { high: 0, medium: 0, low: 0 };
  const pages = new Set<string>();
  for (const note of annotations) {
    priorities[note.priority]++;
    pages.add(note.capture.url);
  }
  return { ...batch, comments: annotations.length, pages: pages.size, priorities };
}

type DeskEntry = { row: Round; origins: string[] };
async function inGroups<A, B>(items: A[], load: (item: A) => Promise<B>, size = 6) {
  const result: B[] = [];
  for (let i = 0; i < items.length; i += size)
    result.push(...await Promise.all(items.slice(i, i + size).map(load)));
  return result;
}
export class JsonRounds implements RoundStore {
  constructor(private files: Files) {}
  private async read<T>(key: string): Promise<T | null> {
    const file = await this.files.read(key);
    return file ? (JSON.parse(file.text) as T) : null;
  }
  private async enableStorage(project: Project) {
    const key = projectKey(project.id);
    for (let i = 0; i < 20; i++) {
      const file = await this.files.read(key);
      const doc: ProjectDoc = file ? JSON.parse(file.text) : { project, rounds: [] };
      if (doc.storage) return;
      doc.storage = true;
      if (await this.files.write(key, JSON.stringify(doc), file?.etag ?? null)) return;
    }
    throw new StoreError(409, "The project changed during connection. Try connecting again.");
  }
  async reserve(project: Project, user: User, now: number, resume?: string, localSign?: Files["sign"]): Promise<StorageConnection> {
    const sign = this.files.sign || localSign;
    if (!sign || !user.email || user.scope?.projectId !== project.id || !project.origins.includes(user.scope.origin))
      throw new StoreError(403, "Use a verified connection to this project.");
    const { repoName, linearIssue, ...snapshot } = project;
    let reservation: Reservation = { user, project: snapshot, issuedAt: now };
    if (resume) {
      const saved = await this.read<Reservation>(slotKey(resume));
      if (!saved || saved.user.id !== user.id || saved.project.id !== project.id || saved.user.scope?.origin !== user.scope.origin)
        throw new StoreError(403, "This pending round belongs to another connection.");
      reservation = saved;
    }
    const ids = resume ? [resume] : Array.from({ length: 3 }, () => randomUUID());
    const expiresAt = now + 60 * 60_000;
    // One counter per verified account bounds storage and signing requests across deployments.
    const limitKey = `submission-limits/${digest(user.id)}.json`;
    for (let i = 0; ; i++) {
      const file = await this.files.read(limitKey);
      let limit: { start: number; used: number } = file ? JSON.parse(file.text) : { start: now, used: 0 };
      if (now - limit.start >= 60 * 60_000) limit = { start: now, used: 0 };
      if (limit.used + ids.length > 48) throw new StoreError(429, "Too many connections. Try again in an hour.");
      limit.used += ids.length;
      if (await this.files.write(limitKey, JSON.stringify(limit), file?.etag ?? null)) break;
      if (i === 19) throw new StoreError(409, "Another connection is in progress. Try again.");
    }
    await this.enableStorage(project);
    const slots = await Promise.all(ids.map(async id => {
      if (!resume && !(await this.files.write(slotKey(id), JSON.stringify(reservation), null)))
        throw new StoreError(409, "Try connecting again.");
      return { id, expiresAt, ...await sign(uploadKey(project.id, id), expiresAt) };
    }));
    return { user: reservation.user, project: reservation.project, slots };
  }
  async hasSlot(id: string) {
    return Boolean(await this.files.read(slotKey(id)));
  }
  async localUpload(id: string, origin: string, body?: string) {
    const slot = await this.read<Reservation>(slotKey(id));
    if (!slot || slot.user.scope?.origin !== origin) throw new StoreError(403, "Invalid submission slot.");
    const key = uploadKey(slot.project.id, id);
    if (body === undefined) {
      const file = await this.files.read(key);
      if (!file) throw new StoreError(404, "This slot is empty.");
      return file.text;
    }
    if (!(await this.files.write(key, body, null))) throw new StoreError(409, "This slot already has feedback.");
    return "";
  }
  private async rejectSlot(projectId: string, id: string) {
    const key = projectKey(projectId);
    for (let i = 0; i < 20; i++) {
      const file = await this.files.read(key);
      if (!file) throw new Error("Missing submission project.");
      const doc: ProjectDoc = JSON.parse(file.text);
      doc.rejected ||= [];
      if (doc.rejected.includes(id)) return;
      doc.rejected.push(id);
      if (await this.files.write(key, JSON.stringify(doc), file.etag)) return;
    }
    throw new StoreError(409, "The inbox changed. Reload the inbox.");
  }
  private async importUploads(doc: ProjectDoc) {
    if (!doc.storage) return false;
    // Only uploaded slots appear in this prefix. Settled payloads are never fetched again.
    const received = await this.files.list(uploadPrefix(doc.project.id));
    received.sort((a,b) => a.uploadedAt - b.uploadedAt || a.key.localeCompare(b.key));
    const settled = new Set([...doc.rounds, ...(doc.rejected || [])]);
    let changed = false;
    for (const entry of received) {
      const id = entry.key.split("/").pop()!.replace(/\.json$/, "");
      if (settled.has(id)) continue;
      const [slot, file] = await Promise.all([this.read<Reservation>(slotKey(id)), this.files.read(entry.key)]);
      if (!file) continue;
      let input: BatchInput | undefined;
      if (slot?.project.id === doc.project.id && slot.user.scope?.projectId === doc.project.id && Buffer.byteLength(file.text) <= batchLimit) {
        let value: unknown;
        try { value = JSON.parse(file.text); } catch { /* Invalid uploads consume only their own slot. */ }
        const parsed = batchInputSchema.strict().safeParse(value);
        if (parsed.success && parsed.data.id === id && !validateBatch(parsed.data, slot.project, slot.user.scope.origin)) input = parsed.data;
      }
      if (input && slot) await this.submit(input, slot.project, slot.user, entry.uploadedAt);
      else await this.rejectSlot(doc.project.id, id);
      changed = true;
    }
    return changed;
  }
  private async loadProject(key: string) {
    const file = await this.files.read(key);
    if (!file) return null;
    const doc: ProjectDoc = JSON.parse(file.text);
    if (!await this.importUploads(doc)) return { doc, etag: file.etag };
    const fresh = await this.files.read(key);
    return fresh ? { doc: JSON.parse(fresh.text) as ProjectDoc, etag: fresh.etag } : null;
  }
  async projects(seeds: Project[] = []) {
    const list = new Map(seeds.map((p) => [p.id, p]));
    for (const { key } of await this.files.list("projects/")) {
      const doc = await this.read<ProjectDoc>(key);
      if (doc) list.set(doc.project.id, doc.project);
    }
    return [...list.values()];
  }
  async createProject(input: ProjectInput, user: User) {
    if (user.role !== "reviewer" || user.scope)
      throw new StoreError(403, "Only reviewers can create projects.");
    const url = new URL(input.previewUrl),
      origins = [...new Set([url.origin, ...(input.origins || [])])];
    for (const origin of origins) {
      const page = new URL(origin);
      if (
        !["http:", "https:"].includes(page.protocol) ||
        page.username ||
        page.password ||
        page.origin !== origin
      )
        throw new StoreError(400, "Use exact HTTP or HTTPS origins.");
    }
    const project: Project = {
      id: randomUUID(),
      name: input.name,
      previewUrl: url.href,
      origins,
      repo: "",
      ...(input.repoName ? { repoName: input.repoName } : {}),
      ...(input.linearIssue ? { linearIssue: input.linearIssue } : {}),
      branch: "",
      baseSha: "",
      breakpoints: structuredClone(defaultBreakpoints),
    };
    if (
      !(await this.files.write(
        projectKey(project.id),
        JSON.stringify({ project, rounds: [] }),
        null,
      ))
    )
      throw new StoreError(409, "Project already exists.");
    return project;
  }
  async updateProject(id: string, input: ProjectInput, user: User) {
    if (user.role !== "reviewer" || user.scope) throw new StoreError(403,"Only reviewers can update projects.");
    const url = new URL(input.previewUrl), origins = [...new Set([url.origin,...(input.origins || [])])];
    for (const origin of origins) {
      const page = new URL(origin);
      if (!["http:","https:"].includes(page.protocol) || page.username || page.password || page.origin !== origin)
        throw new StoreError(400,"Use exact HTTP or HTTPS origins.");
    }
    for (let i=0;i<20;i++) {
      const file = await this.files.read(projectKey(id));
      if (!file) throw new StoreError(404,"Project not found.");
      const doc: ProjectDoc = JSON.parse(file.text);
      doc.project = {
        ...doc.project,
        name: input.name,
        previewUrl: url.href,
        origins,
      };
      if (input.repoName) doc.project.repoName = input.repoName;
      else if (input.repoName === "") delete doc.project.repoName;
      if (input.linearIssue) doc.project.linearIssue = input.linearIssue;
      else if (input.linearIssue === "") delete doc.project.linearIssue;
      if (await this.files.write(projectKey(id),JSON.stringify(doc),file.etag)) return doc.project;
    }
    throw new StoreError(409,"Project changed while saving. Retry your changes.");
  }
  async withProjectArchives(projects: Project[]) {
    if (!projects.length) return projects;
    const archives = new Map(await this.read<ProjectArchive[]>(projectArchivesKey) ?? []);
    return projects.map((project) => {
      const archivedAt = archives.get(project.id);
      return archivedAt ? { ...project, archivedAt } : project;
    });
  }
  async setProjectArchived(project: Project, archived: boolean, user: User, now: number) {
    if (user.role !== "reviewer" || user.scope) throw new StoreError(403, "Only reviewers can archive projects.");
    for (let i = 0; i < 20; i++) {
      const file = await this.files.read(projectArchivesKey);
      const records: ProjectArchive[] = file ? JSON.parse(file.text) : [];
      const archives = new Map(records);
      const previous = archives.get(project.id);
      const archivedAt = archived ? previous ?? new Date(now).toISOString() : undefined;
      const result = archivedAt ? { ...project, archivedAt } : project;
      if (archivedAt === previous) return result;
      if (archivedAt) archives.set(project.id, archivedAt);
      else archives.delete(project.id);
      if (await this.files.write(projectArchivesKey, JSON.stringify([...archives]), file?.etag ?? null)) return result;
    }
    throw new StoreError(409, "Project archive changed. Try again.");
  }
  private check(batch: Batch, input: BatchInput, user: User) {
    if (batch.author.id !== user.id)
      throw new StoreError(403, "This round belongs to another author.");
    if (batch.hash !== batchHash(input, batch.project, user.id))
      throw new StoreError(
        409,
        "This round already contains different feedback.",
      );
  }
  private async register(batch: Batch) {
    const key = projectKey(batch.projectId);
    for (let i = 0; i < 20; i++) {
      const file = await this.files.read(key);
      const doc: ProjectDoc = file
        ? JSON.parse(file.text)
        : { project: batch.project, rounds: [] };
      if (doc.rounds.includes(batch.id))
        return doc.rounds.indexOf(batch.id) + 1;
      doc.rounds.push(batch.id);
      if (await this.files.write(key, JSON.stringify(doc), file?.etag || null))
        return doc.rounds.length;
    }
    throw new StoreError(
      409,
      "Another round is being saved. Retry this submission.",
    );
  }
  async replay(input: BatchInput, user: User): Promise<Batch | null> {
    const batch = await this.read<Batch>(roundKey(input.id));
    if (!batch) return null;
    this.check(batch, input, user);
    await this.register(batch);
    return this.get(batch.id, user);
  }
  async submit(
    input: BatchInput,
    project: Project,
    user: User,
    now = Date.now(),
  ) {
    const prior = await this.replay(input, user);
    if (prior) return prior;
    const batch: Batch = {
      ...structuredClone(input),
      project: structuredClone(project),
      author: structuredClone(user),
      status: "submitted",
      version: 1,
      hash: batchHash(input, project, user.id),
      createdAt: new Date(now).toISOString(),
      approvedBy: null,
      approvedAt: null,
      jobId: null,
      events: [
        {
          at: new Date(now).toISOString(),
          actor: user.email,
          text: "Round submitted for review.",
        },
      ],
      result: null,
    };
    if (
      !(await this.files.write(roundKey(batch.id), JSON.stringify(batch), null))
    ) {
      const saved = await this.replay(input, user);
      if (saved) return saved;
      throw new StoreError(409, "Retry this submission.");
    }
    await this.register(batch);
    return this.get(batch.id, user);
  }
  async get(id: string, user: User, _now?: number): Promise<Batch> {
    let saved = await this.read<Batch>(roundKey(id));
    if (!saved) {
      const slot = await this.read<Reservation>(slotKey(id));
      if (slot && (slot.user.id === user.id || (user.role === "reviewer" && !user.scope))) {
        const project = await this.read<ProjectDoc>(projectKey(slot.project.id));
        if (project && await this.importUploads(project)) saved = await this.read<Batch>(roundKey(id));
      }
    }
    if (!saved) throw new StoreError(404, "Round not found.");
    if (
      (user.role !== "reviewer" && saved.author.id !== user.id) ||
      (user.scope &&
        (saved.projectId !== user.scope.projectId ||
          saved.annotations.some(
            (a) => new URL(a.capture.url).origin !== user.scope!.origin,
          )))
    )
      throw new StoreError(403, "You cannot read this round.");
    const doc = await this.read<ProjectDoc>(projectKey(saved.projectId));
    return this.decorate(saved, user, doc?.rounds.indexOf(id) ?? -1, doc?.project ?? saved.project, doc?.links?.[id]);
  }
  private async decorate<T extends Round | Batch>(batch: T, user: User, position: number, project: Project, link?: RoundLink, keys?: Set<string>) {
    const id = batch.id;
    const exists = (key: string) => !keys || keys.has(key);
    const [issue, approval, removal] = await Promise.all([
      (!user.scope || link) && exists(linearIssueKey(id)) ? this.read<{url: string}>(linearIssueKey(id)) : null,
      exists(approvalKey(id)) ? this.read<Approval>(approvalKey(id)) : null,
      this.read<Removal>(removalKey(id)),
    ]);
    batch.round = position >= 0 ? position + 1 : undefined;
    if (!user.scope) {
      batch.linearIssueOverride = issue?.url || undefined;
      batch.linearIssue = batch.linearIssueOverride || project.linearIssue;
    }
    if (link && link.repoName === project.repoName?.trim().toLowerCase() && link.issue === issueRef(issue?.url || project.linearIssue)) {
      const archived = archivedAt(link, batch);
      if (archived) batch.archivedAt = archived;
      if (link.pull && "comments" in batch && user.role === "reviewer" && !user.scope) {
        batch.pullRequest = { number: link.pull.number, url: link.pull.url };
      }
    }
    if (approval) {
      if (approval.hash !== batch.hash || approval.version !== batch.version)
        throw new StoreError(409, "Approval does not match this round.");
      batch.status = "approved";
      batch.approvedBy = approval.by;
      batch.approvedAt = approval.at;
      batch.events.push({
        at: approval.at,
        actor: approval.by.email,
        text: "Round approved.",
      });
    }
    if (removal) {
      batch.deletedAt = removal.deletedAt;
      batch.events.push({ at: removal.at, actor: removal.by.email, text: removal.deletedAt ? "Round deleted." : "Round restored." });
    }
    if (batch.deletedAt && (user.role !== "reviewer" || user.scope))
      throw new StoreError(404, "Round not found.");
    return batch;
  }
  private async deskEntries(doc: ProjectDoc) {
    const key = `desk/v1/${encodeURIComponent(doc.project.id)}.json`;
    const prior = await this.files.read(key);
    const entries: DeskEntry[] = prior ? JSON.parse(prior.text) : [];
    const byId = new Map(entries.map(entry => [entry.row.id, entry]));
    const missing = doc.rounds.filter(id => !byId.has(id));
    if (missing.length) {
      const additions = await inGroups(missing, async id => {
        const batch = await this.read<Batch>(roundKey(id));
        if (!batch) return null;
        const origins = [...new Set(batch.annotations.map(a => new URL(a.capture.url).origin))];
        return { row: summarize(batch), origins };
      });
      for (const entry of additions) if (entry) byId.set(entry.row.id, entry);
      // A concurrent rebuild can win. The project manifest supplies any missing IDs on the next read.
      try {
        await this.files.write(key, JSON.stringify([...byId.values()]), prior?.etag ?? null);
      } catch {
        // The index is disposable. Serve the verified rows even if private storage is read-only.
      }
    }
    return byId;
  }
  async summaries(user: User) {
    const projectFiles = user.scope
      ? [{ key: projectKey(user.scope.projectId) }]
      : await this.files.list("projects/");
    const docs = await inGroups(projectFiles, async ({key}) => (await this.loadProject(key))?.doc);
    const [approvals, issues] = await Promise.all([
      this.files.list("approvals/"), user.scope && !docs.some(doc => doc?.links) ? [] : this.files.list("linear-issues/"),
    ]);
    const keys = new Set([...approvals, ...issues].map(f => f.key));
    const groups = await inGroups(docs, async doc => {
      if (!doc?.rounds.length) return [];
      const entries = await this.deskEntries(doc);
      const visible = await inGroups(doc.rounds.map((id, position) => ({id, position})), async ({id, position}) => {
        const entry = entries.get(id);
        if (!entry || (user.role !== "reviewer" && entry.row.author.id !== user.id)) return null;
        if (user.scope && (entry.row.projectId !== user.scope.projectId ||
            entry.origins.some(origin => origin !== user.scope!.origin))) return null;
        const link = doc.links?.[id];
        if (link && archivedAt(link, entry.row) && link.repoName === doc.project.repoName?.trim().toLowerCase()
            && !keys.has(linearIssueKey(id)) && link.issue === issueRef(doc.project.linearIssue)) return null;
        try {
          const row = await this.decorate(entry.row, user, position, doc.project, link, keys);
          return row.deletedAt || row.archivedAt ? null : row;
        } catch (e) {
          if (e instanceof StoreError && e.status === 404) return null;
          throw e;
        }
      });
      return visible.filter(row => row !== null);
    }, 2);
    return groups.flat().sort((a,b) => b.createdAt.localeCompare(a.createdAt) || (b.round ?? 0) - (a.round ?? 0));
  }
  async list(user: User, projectId?: string, _now?: number, includeDeleted = false) {
    const list: Batch[] = [];
    for (const project of await this.projects()) {
      if (
        (projectId && project.id !== projectId) ||
        (user.scope && project.id !== user.scope.projectId)
      )
        continue;
      const doc = (await this.loadProject(projectKey(project.id)))?.doc;
      for (const id of doc?.rounds || []) {
        try {
          const batch = await this.get(id, user);
          if (!batch.archivedAt && (!batch.deletedAt || includeDeleted)) list.push(batch);
        } catch (e) {
          if (!(e instanceof StoreError && [403, 404].includes(e.status))) throw e;
        }
      }
    }
    return list.sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) ||
        (b.round || 0) - (a.round || 0),
    );
  }
  async syncPullRequests(repos: string[], lookup: (repo: string, issue: string) => Promise<PullMatch | null>) {
    const results = new Map<string, Promise<PullMatch | null>>();
    let archived = 0;
    let failures = false;
    let conflict = false;
    for (const { key } of await this.files.list("projects/")) {
      const snapshot = await this.loadProject(key);
      if (!snapshot) continue;
      const { doc, etag } = snapshot;
      const repoName = doc.project.repoName?.trim().toLowerCase();
      const matches = repoName ? repos.filter(repo => repo === repoName || repo.endsWith("/" + repoName)) : [];
      if (!repoName || matches.length !== 1) continue;
      const repo = matches[0];
      const entries = await this.deskEntries(doc);
      const links = { ...doc.links };
      let changed = false;
      let newlyArchived = 0;
      await inGroups(doc.rounds, async id => {
        const entry = entries.get(id);
        if (!entry) return;
        const [override, removal] = await Promise.all([
          this.read<{url: string}>(linearIssueKey(id)), this.read<Removal>(removalKey(id)),
        ]);
        if (removal?.deletedAt) return;
        const url = override?.url || doc.project.linearIssue;
        if (!url) return;
        const issue = issueRef(url), prior = links[id];
        const sameRef = prior?.issue === issue && prior.repoName === repoName;
        if (sameRef && archivedAt(prior, entry.row)) return;
        const cacheKey = repo + ":" + issue;
        let result = results.get(cacheKey);
        if (!result) {
          result = lookup(repo, url);
          results.set(cacheKey, result);
        }
        let pull;
        try {
          pull = await result;
        } catch {
          failures = true;
          return;
        }
        if (!pull) {
          if (prior?.pull) {
            if (prior.restoredPull) links[id] = { ...prior, pull: null };
            else delete links[id];
            changed = true;
          }
          return;
        }
        if (sameRef && prior.pull?.url === pull.url && prior.pull.mergedAt === pull.mergedAt) return;
        const link = { repoName, issue, pull, restoredPull: prior?.restoredPull };
        if (archivedAt(link, entry.row)) newlyArchived++;
        links[id] = link;
        changed = true;
      }, 4);
      if (changed) {
        doc.links = links;
        if (await this.files.write(key, JSON.stringify(doc), etag)) archived += newlyArchived;
        else conflict = true;
      }
    }
    if (failures) throw new StoreError(503, "GitHub could not confirm all PRs. Retry the check.");
    if (conflict) throw new StoreError(409, "A project changed during the archive check. Retry the check.");
    return { checked: results.size, archived };
  }

  async restoreArchived(id: string, user: User) {
    if (user.scope || user.role !== "reviewer")
      throw new StoreError(403, "Only reviewers can restore archived rounds.");
    const round = await this.get(id, user);
    if (round.deletedAt) throw new StoreError(404, "Round not found.");
    if (!round.archivedAt) return round;
    const key = projectKey(round.projectId);
    const file = await this.files.read(key);
    if (!file) throw new StoreError(404, "Round not found.");
    const doc: ProjectDoc = JSON.parse(file.text);
    const link = doc.links?.[id];
    if (!link || link.issue !== issueRef(round.linearIssue) || !link.pull || link.pull.mergedAt !== round.archivedAt)
      throw new StoreError(409, "The PR link changed. Reload the round.");
    link.restoredPull = link.pull.url;
    if (!await this.files.write(key, JSON.stringify(doc), file.etag))
      throw new StoreError(409, "The project changed. Retry restoring the round.");
    return this.get(id, user);
  }
  async setLinearIssue(id: string, issue: string, user: User) {
    if (user.role !== "reviewer" || user.scope)
      throw new StoreError(403, "Only reviewers can change a round’s Linear issue.");
    const round = await this.get(id, user);
    if (round.deletedAt) throw new StoreError(404, "Round not found.");
    const key = linearIssueKey(id);
    for (let i = 0; i < 20; i++) {
      const file = await this.files.read(key);
      if ((file ? (JSON.parse(file.text) as { url: string }).url : "") === issue)
        return this.get(id, user);
      if (await this.files.write(key, JSON.stringify({ url: issue }), file?.etag ?? null))
        return this.get(id, user);
    }
    throw new StoreError(409, "The Linear issue changed while saving. Try again.");
  }
  async approve(
    id: string,
    user: User,
    version: number,
    hash: string,
    now = Date.now(),
  ) {
    if (user.role !== "reviewer" || user.scope)
      throw new StoreError(403, "Only reviewers can approve rounds.");
    const batch = await this.get(id, user);
    if (batch.deletedAt) throw new StoreError(404, "Round not found.");
    if (batch.version !== version || batch.hash !== hash)
      throw new StoreError(409, "This round changed. Reload before approving.");
    if (!batch.approvedAt)
      await this.files.write(
        approvalKey(id),
        JSON.stringify({
          by: user,
          at: new Date(now).toISOString(),
          version,
          hash,
        }),
        null,
      );
    return this.get(id, user);
  }
  private async setRemoved(id: string, user: User, removed: boolean, now: number) {
    if (user.role !== "reviewer" || user.scope)
      throw new StoreError(403, "Only reviewers can delete or restore rounds.");
    await this.get(id, user);
    for (let i = 0; i < 20; i++) {
      const file = await this.files.read(removalKey(id));
      const prior: Removal | null = file ? JSON.parse(file.text) : null;
      if (Boolean(prior?.deletedAt) === removed) return this.get(id, user);
      const at = new Date(now).toISOString();
      if (await this.files.write(removalKey(id), JSON.stringify({ deletedAt: removed ? at : null, at, by: user }), file?.etag || null))
        return this.get(id, user);
    }
    throw new StoreError(409, "This round changed. Refresh and try again.");
  }
  remove(id: string, user: User, now = Date.now()) {
    return this.setRemoved(id, user, true, now);
  }
  restore(id: string, user: User, now = Date.now()) {
    return this.setRemoved(id, user, false, now);
  }

}
