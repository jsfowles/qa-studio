import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Batch, BatchInput, Project, User } from "../shared/model.js";

export class StoreError extends Error {
  constructor(
    public status: 400 | 403 | 404 | 409 | 429 | 503,
    message: string,
  ) {
    super(message);
  }
}
export type Query = <
  T extends Record<string, unknown> = Record<string, unknown>,
>(
  sql: string,
  params?: unknown[],
) => Promise<{ rows: T[] }>;
export type Db = {
  tx<T>(fn: (query: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, val]) => `${JSON.stringify(key)}:${canonical(val)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export function repoKey(value: string) {
  const url = new URL(
    value
      .trim()
      .replace(/^git@([^:]+):/, "https://$1/")
      .replace(/^ssh:\/\/git@/, "https://"),
  );
  const path = url.pathname.replace(/\.git$/, "").replace(/\/$/, "");
  return `${url.hostname.toLowerCase()}${url.port ? ":" + url.port : ""}${
    url.hostname.toLowerCase() === "github.com" ? path.toLowerCase() : path
  }`;
}
const destination = (project: Project) =>
  canonical([repoKey(project.repo), project.branch]);
export const digest = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");
export function batchHash(input: BatchInput, project: Project, authorId: string) {
  return digest({ input, project, authorId });
}
const timestamp = (now: number) => new Date(now).toISOString();
export type Job = {
  id: string;
  batchId: string;
  leaseId: string;
  leaseUntil: string;
  batch: Batch;
};
type JobRow = {
  id: string;
  batch_id: string;
  state: string;
  lease_id: string | null;
  lease_until: Date | string | null;
  worker_id: string | null;
} & Record<string, unknown>;

export class Store {
  constructor(private db: Db) {}
  close() {
    return this.db.close();
  }
  private async read(q: Query, id: string, lock = false) {
    const { rows } = await q<{ body: Batch }>(
      `SELECT body FROM qa_batches WHERE id=$1${lock ? " FOR UPDATE" : ""}`,
      [id],
    );
    if (!rows[0]) throw new StoreError(404, "Batch not found.");
    return rows[0].body;
  }
  private async save(q: Query, batch: Batch) {
    await q("UPDATE qa_batches SET body=$2::jsonb WHERE id=$1", [
      batch.id,
      JSON.stringify(batch),
    ]);
  }
  private async event(
    q: Query,
    batch: Batch,
    actor: string,
    text: string,
    now: number,
  ) {
    const event = { at: timestamp(now), actor, text };
    batch.events.push(event);
    await q(
      "INSERT INTO qa_events (batch_id,at,actor,text) VALUES ($1,$2,$3,$4)",
      [batch.id, event.at, actor, text],
    );
  }
  private check(batch: Batch, version: number, hash: string) {
    if (batch.version !== version || batch.hash !== hash)
      throw new StoreError(
        409,
        "The reviewed batch has changed. Reload it before continuing.",
      );
  }
  private replayMatch(existing: Batch, input: BatchInput, author: User) {
    if (existing.author.id !== author.id)
      throw new StoreError(403, "This batch ID belongs to another author.");
    if (existing.hash !== batchHash(input, existing.project, author.id))
      throw new StoreError(
        409,
        "This batch ID already contains different feedback.",
      );
    if (existing.deletedAt && (author.role !== "reviewer" || author.scope))
      throw new StoreError(404, "Round not found.");
    return existing;
  }
  async replay(input: BatchInput, author: User): Promise<Batch | null> {
    return this.db.tx(async (q) => {
      const { rows } = await q<{ body: Batch }>(
        "SELECT body FROM qa_batches WHERE id=$1",
        [input.id],
      );
      return rows[0] ? this.replayMatch(rows[0].body, input, author) : null;
    });
  }
  async submit(
    input: BatchInput,
    project: Project,
    author: User,
    now = Date.now(),
  ) {
    const hash = batchHash(input, project, author.id);
    return this.db.tx(async (q) => {
      const batch: Batch = {
        ...input,
        project,
        author,
        status: "submitted",
        version: 1,
        hash,
        createdAt: timestamp(now),
        approvedBy: null,
        approvedAt: null,
        jobId: null,
        events: [],
        result: null,
      };
      const { rows } = await q(
        "INSERT INTO qa_batches (id,author_id,body,created_at) VALUES ($1,$2,$3::jsonb,$4) ON CONFLICT DO NOTHING RETURNING id",
        [input.id, author.id, JSON.stringify(batch), batch.createdAt],
      );
      if (!rows.length) {
        const existing = await this.read(q, input.id, true);
        return this.replayMatch(existing, input, author);
      }
      await this.event(
        q,
        batch,
        author.email,
        "Submitted for review. No agent has started.",
        now,
      );
      await this.save(q, batch);
      return batch;
    });
  }
  async list(user: User, projectId?: string, now = Date.now(), includeDeleted = false) {
    return this.db.tx(async (q) => {
      await this.expire(q, now);
      const { rows } = await q<{ body: Batch }>(
        "SELECT body FROM qa_batches WHERE ($1::text IS NULL OR author_id=$1) AND ($2::text IS NULL OR body->>'projectId'=$2) AND ($3::boolean OR body->>'deletedAt' IS NULL) ORDER BY created_at DESC LIMIT CASE WHEN $3::boolean THEN NULL ELSE 200 END",
        [user.role === "reviewer" ? null : user.id, projectId || null, includeDeleted && user.role === "reviewer" && !user.scope],
      );
      return rows
        .map((row) => row.body)
        .filter(
          (batch) =>
            (!batch.deletedAt || (includeDeleted && user.role === "reviewer" && !user.scope)) &&
            (user.role === "reviewer" || batch.author.id === user.id) &&
            (!projectId || batch.projectId === projectId) &&
            (!user.scope ||
              batch.annotations.every(
                (a) => new URL(a.capture.url).origin === user.scope!.origin,
              )),
        );
    });
  }
  async get(id: string, user: User, now = Date.now()) {
    return this.db.tx(async (q) => {
      await this.expire(q, now);
      const batch = await this.read(q, id);
      if (user.role !== "reviewer" && batch.author.id !== user.id)
        throw new StoreError(403, "You cannot read this batch.");
      if (batch.deletedAt && (user.role !== "reviewer" || user.scope))
        throw new StoreError(404, "Round not found.");
      return batch;
    });
  }
  private async setRemoved(id: string, user: User, removed: boolean, now: number) {
    if (user.role !== "reviewer" || user.scope)
      throw new StoreError(403, "Only reviewers can delete or restore rounds.");
    return this.db.tx(async q => {
      const batch = await this.read(q, id, true);
      if (["queued", "running"].includes(batch.status))
        throw new StoreError(409, "Wait for agent work to finish before deleting this round.");
      if (Boolean(batch.deletedAt) === removed) return batch;
      batch.deletedAt = removed ? timestamp(now) : null;
      await this.event(q, batch, user.email, removed ? "Round deleted." : "Round restored.", now);
      await this.save(q, batch);
      return batch;
    });
  }
  remove(id: string, user: User, now = Date.now()) {
    return this.setRemoved(id, user, true, now);
  }
  restore(id: string, user: User, now = Date.now()) {
    return this.setRemoved(id, user, false, now);
  }
  async approve(
    id: string,
    user: User,
    version: number,
    hash: string,
    now = Date.now(),
  ) {
    if (user.role !== "reviewer")
      throw new StoreError(403, "Only reviewers can approve batches.");
    return this.db.tx(async (q) => {
      const batch = await this.read(q, id, true);
      this.check(batch, version, hash);
      if (batch.deletedAt) throw new StoreError(404, "Round not found.");
      if (batch.approvedAt) return batch;
      batch.status = "approved";
      batch.approvedBy = user;
      batch.approvedAt = timestamp(now);
      await this.event(
        q,
        batch,
        user.email,
        `Approved version ${version} (${hash}) for ${batch.project.repo}, ${batch.project.branch}, ${batch.project.baseSha}.`,
        now,
      );
      await this.save(q, batch);
      return batch;
    });
  }
  async start(
    id: string,
    user: User,
    version: number,
    hash: string,
    now = Date.now(),
  ) {
    if (user.role !== "reviewer")
      throw new StoreError(403, "Only reviewers can start agents.");
    return this.db.tx(async (q) => {
      const batch = await this.read(q, id, true);
      this.check(batch, version, hash);
      if (batch.deletedAt) throw new StoreError(404, "Round not found.");
      if (!batch.approvedAt)
        throw new StoreError(
          409,
          "Approve this exact batch before starting an agent.",
        );
      if (batch.jobId) return batch;
      const jobId = randomUUID();
      await q(
        "INSERT INTO qa_jobs (id,batch_id,state,created_at) VALUES ($1,$2,$3,$4)",
        [jobId, id, "queued", timestamp(now)],
      );
      batch.jobId = jobId;
      batch.status = "queued";
      await this.event(
        q,
        batch,
        user.email,
        "Queued for the worker. No agent has started yet.",
        now,
      );
      await this.save(q, batch);
      return batch;
    });
  }
  private async expire(q: Query, now: number) {
    const expired = await q<JobRow>(
      "SELECT * FROM qa_jobs WHERE state IN ('claimed','running') AND lease_until <= $1 FOR UPDATE SKIP LOCKED",
      [timestamp(now)],
    );
    for (const job of expired.rows) {
      await q(
        "UPDATE qa_jobs SET state='needs_attention',lease_id=NULL,lease_until=NULL WHERE id=$1",
        [job.id],
      );
      const batch = await this.read(q, job.batch_id, true);
      batch.status = "needs_attention";
      batch.result = {
        ...batch.result,
        summary:
          "The worker disconnected. Check its previous run before starting another agent.",
      };
      await this.event(
        q,
        batch,
        "worker",
        "Worker lease expired. Check the previous run before retrying; it will not restart automatically.",
        now,
      );
      await this.save(q, batch);
    }
  }
  async claim(
    workerId: string,
    projectIds: string[],
    now = Date.now(),
    leaseMs = 60000,
  ): Promise<Job | null> {
    return this.db.tx(async (q) => {
      // Claims serialize their destination check across worker processes and project aliases.
      await q("SELECT pg_advisory_xact_lock(87144213)");
      await this.expire(q, now);
      const active = await q<{ body: Batch }>(
        "SELECT b.body FROM qa_jobs j JOIN qa_batches b ON b.id=j.batch_id WHERE j.state IN ('claimed','running','needs_attention')",
      );
      const busy = new Set(
        active.rows.map((row) => destination(row.body.project)),
      );
      const { rows } = await q<JobRow & { body: Batch }>(
        "SELECT j.*,b.body FROM qa_jobs j JOIN qa_batches b ON b.id=j.batch_id WHERE j.state='queued' AND b.body->>'projectId'=ANY($1::text[]) ORDER BY j.created_at FOR UPDATE OF j SKIP LOCKED",
        [projectIds],
      );
      const row = rows.find((row) => !busy.has(destination(row.body.project)));
      if (!row) return null;
      const leaseId = randomUUID(),
        leaseUntil = timestamp(now + leaseMs);
      await q(
        "UPDATE qa_jobs SET state='claimed',lease_id=$2,lease_until=$3,worker_id=$4 WHERE id=$1",
        [row.id, leaseId, leaseUntil, workerId],
      );
      const batch = await this.read(q, row.batch_id, true);
      await this.event(
        q,
        batch,
        "worker",
        "Worker claimed the job and is checking its checkout.",
        now,
      );
      await this.save(q, batch);
      return { id: row.id, batchId: row.batch_id, leaseId, leaseUntil, batch };
    });
  }
  private async fenced(q: Query, id: string, leaseId: string, now: number) {
    const { rows } = await q<JobRow>(
      "SELECT * FROM qa_jobs WHERE id=$1 FOR UPDATE",
      [id],
    );
    const job = rows[0];
    if (
      !job ||
      job.lease_id !== leaseId ||
      !job.lease_until ||
      new Date(job.lease_until).getTime() <= now ||
      !["claimed", "running"].includes(job.state)
    )
      throw new StoreError(409, "The worker lease is no longer valid.");
    return job;
  }
  async heartbeat(
    id: string,
    leaseId: string,
    now = Date.now(),
    leaseMs = 60000,
  ) {
    return this.db.tx(async (q) => {
      await this.fenced(q, id, leaseId, now);
      const until = timestamp(now + leaseMs);
      await q("UPDATE qa_jobs SET lease_until=$2 WHERE id=$1", [id, until]);
      return { leaseUntil: until };
    });
  }
  async started(
    id: string,
    leaseId: string,
    threadId: string,
    now = Date.now(),
  ) {
    return this.db.tx(async (q) => {
      const job = await this.fenced(q, id, leaseId, now);
      const batch = await this.read(q, job.batch_id, true);
      if (job.state === "running") {
        if (batch.result?.threadId !== threadId)
          throw new StoreError(
            409,
            "A different thread already started this job.",
          );
        return batch;
      }
      await q("UPDATE qa_jobs SET state='running' WHERE id=$1", [id]);
      batch.status = "running";
      batch.result = { summary: "Agent is working.", threadId };
      await this.event(
        q,
        batch,
        "worker",
        `Codex started thread ${threadId}.`,
        now,
      );
      await this.save(q, batch);
      return batch;
    });
  }
  async result(
    id: string,
    leaseId: string,
    result: {
      status: "completed" | "failed" | "needs_attention";
      summary: string;
      threadId?: string;
      exitCode?: number;
    },
    now = Date.now(),
  ) {
    return this.db.tx(async (q) => {
      const job = await this.fenced(q, id, leaseId, now);
      const batch = await this.read(q, job.batch_id, true);
      if (
        result.status === "completed" &&
        (job.state !== "running" || !batch.result?.threadId)
      )
        throw new StoreError(
          409,
          "Completion requires a confirmed agent start.",
        );
      if (
        result.threadId &&
        batch.result?.threadId &&
        result.threadId !== batch.result.threadId
      )
        throw new StoreError(409, "Thread does not match the running job.");
      await q(
        "UPDATE qa_jobs SET state=$2,lease_id=NULL,lease_until=NULL WHERE id=$1",
        [id, result.status],
      );
      batch.status = result.status;
      batch.result = {
        summary: result.summary,
        threadId: batch.result?.threadId || result.threadId,
        ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
      };
      await this.event(
        q,
        batch,
        "worker",
        result.status === "completed"
          ? "Agent finished. Changes still need review."
          : result.status === "failed"
            ? "Agent run failed."
            : "Agent run needs attention.",
        now,
      );
      await this.save(q, batch);
      return batch;
    });
  }
}
export async function createStore(
  opts: { dataDir?: string; connectionString?: string; migrate?: boolean } = {},
) {
  let db: Db;
  if (opts.connectionString) {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({
      connectionString: opts.connectionString,
      max: 5,
      connectionTimeoutMillis: 10000,
    });
    db = {
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn((sql, params) => client.query(sql, params));
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = await PGlite.create(opts.dataDir || "memory://");
    db = {
      tx: (fn) =>
        pg.transaction((tx) => fn((sql, params) => tx.query(sql, params))),
      close: () => pg.close(),
    };
    if (opts.migrate !== false) {
      const schema = await readFile(
        new URL("./schema.sql", import.meta.url),
        "utf8",
      );
      await pg.exec(schema);
    }
  }
  return new Store(db);
}
