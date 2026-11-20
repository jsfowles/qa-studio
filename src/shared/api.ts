import { receiptSchema } from "./model";
import type {
  Batch,
  BatchInput,
  Config,
  User,
  Project,
  ProjectInput,
  FeedbackFile,
  Round,
  StorageConnection,
  SubmissionSlot,
} from "./model";
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export class Api {
  constructor(
    public base = "",
    public token = "",
  ) {}
  async request<T>(path: string, body?: unknown, { anonymous, ...opts }: Pick<RequestInit, "credentials" | "redirect"> & { anonymous?: boolean } = {}): Promise<T> {
    const res = await fetch(`${this.base}/api${path}`, {
      ...opts,
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(this.token && !anonymous ? { Authorization: `Bearer ${this.token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new ApiError(
        data.error || `Request failed (${res.status}).`,
        res.status,
      );
    return data as T;
  }
  config() {
    return this.request<Config>("/config");
  }
  preview(project: string, origin: string) {
    return this.request<Project>(`/preview?project=${encodeURIComponent(project)}&origin=${encodeURIComponent(origin)}`);
  }
  me() {
    return this.request<User>("/me");
  }
  local(persona: "author" | "reviewer") {
    return this.request<{ token: string; user: User }>("/auth/local", {
      persona,
    });
  }
  protected() {
    return this.request<{ token: string; user: User }>("/auth/protected", {});
  }
  google(credential: string) {
    return this.request<{ token: string; user: User }>("/auth/google", {
      credential,
    });
  }
  connect(projectId: string, origin: string, inline?: true) {
    return this.request<{ token: string }>("/connect", { projectId, origin, inline });
  }
  connectStorage(projectId: string, origin: string, resume?: string) {
    return this.request<StorageConnection>("/connect", { projectId, origin, storage: true, resume });
  }
  createProject(input: ProjectInput) {
    return this.request<Project>("/projects", input);
  }
  updateProject(id: string, input: ProjectInput) {
    return this.request<Project>(`/projects/${id}`,input);
  }
  setProjectArchived(id: string, archived: boolean) {
    return this.request<Project>(`/projects/${encodeURIComponent(id)}/archive`, { archived });
  }
  setLinearIssue(id: string, url: string) {
    return this.request<Batch>(`/batches/${encodeURIComponent(id)}/linear-issue`, { url });
  }
  roundJson(id: string) {
    return this.request<FeedbackFile>(`/batches/${id}/json`);
  }
  rounds() {
    return this.request<Round[]>("/rounds");
  }
  restoreArchived(id: string) {
    return this.request<Batch>(`/batches/${encodeURIComponent(id)}/unarchive`, {});
  }
  removeRound(id: string) {
    return this.request<Pick<Batch, "id" | "projectId" | "deletedAt">>(`/batches/${encodeURIComponent(id)}/delete`, {});
  }
  batches(projectId?: string) {
    return this.request<Batch[]>(
      `/batches${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`,
    );
  }
  batch(id: string) {
    return this.request<Batch>(`/batches/${encodeURIComponent(id)}`);
  }
  submit(input: BatchInput) {
    return this.request<Batch>("/batches", input);
  }
  submissionUser() {
    return this.request<User>("/me", undefined, { credentials: "omit", redirect: "error" });
  }
  submitAuthenticated(input: BatchInput) {
    return this.submitReceipt(input, false);
  }
  submitAnonymous(input: BatchInput) {
    return this.submitReceipt(input, true);
  }
  private async submitReceipt(input: BatchInput, anonymous: boolean) {
    const result = await this.request<unknown>("/submit", input, { credentials: "omit", redirect: "error", anonymous });
    const receipt = receiptSchema.safeParse(result);
    if (!receipt.success) throw new Error("Submission was not confirmed. Your drafts are kept.");
    return receipt.data;
  }
  approve(batch: Batch) {
    return this.request<Batch>(`/batches/${batch.id}/approve`, {
      version: batch.version,
      hash: batch.hash,
    });
  }
  start(batch: Batch) {
    return this.request<Batch>(`/batches/${batch.id}/start`, {
      version: batch.version,
      hash: batch.hash,
    });
  }
  handoff(id: string) {
    return this.request<{ text: string }>(`/batches/${id}/handoff`);
  }
}

export async function submitStored(slot: SubmissionSlot, batch: BatchInput) {
  if (slot.id !== batch.id || slot.expiresAt <= Date.now())
    throw new ApiError("Reconnect to submit this round.", 401);
  const body = JSON.stringify(batch);
  const opts = { credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer" } as const;
  try {
    await fetch(slot.putUrl, {
      ...opts, method: "PUT", body, signal: AbortSignal.timeout(20000),
      headers: { "Content-Type": "application/json", "x-content-type": "application/json",
        "x-vercel-blob-access": "private", "x-api-version": "13" },
    });
  } catch { /* A lost response can follow a successful write. Check the immutable copy. */ }
  const result = await fetch(slot.getUrl, { ...opts, signal: AbortSignal.timeout(20000) })
    .catch(() => { throw new Error("Studio could not confirm this round. Retry from the widget. Your drafts are kept."); });
  if (result.status === 401 || result.status === 403) throw new ApiError("Reconnect to check this round.", 401);
  if (!result.ok) throw new Error("Studio could not confirm this round. Retry from the widget. Your drafts are kept.");
  if (await result.text() !== body)
    throw new ApiError("Another review used this submission slot.", 409);
  return { id: batch.id, projectId: batch.projectId, annotationIds: batch.annotations.map(item => item.id) };
}
