import { Api, ApiError } from "../src/shared/api";
import {
  defaultBreakpoints,
  type Batch,
  type FeedbackFile,
  type Project,
  type ProjectInput,
  type Round,
  type User,
} from "../src/shared/model";

type Fixture = {
  author?: string;
  playback?: Record<string, string>;
  projects: Project[];
  rounds: {
    file: FeedbackFile;
    projectId: string;
    title: string;
    round: number;
    sentAt: string;
    source: string;
  }[];
};

export function loadMock() {
  const fixtures = import.meta.glob<Fixture>("./rounds.json", {
    eager: true,
    import: "default",
  });
  const fixture = fixtures["./rounds.json"];
  return fixture ? new MockApi(fixture) : undefined;
}

export class MockApi extends Api {
  readonly playback: Record<string, string>;
  readonly sources: Record<string, string>;
  private projects: Project[];
  private rows: Batch[];
  private readonly user: User = {
    id: "mock", name: "You", email: "", role: "reviewer",
  };

  constructor(private readonly fixture: Fixture) {
    super();
    const author: User = {
      id: "fixture-reviewer",
      name: fixture.author || "Preview reviewer",
      email: "",
      role: "author",
    };
    this.playback = fixture.playback || {};
    this.projects = structuredClone(fixture.projects);
    this.sources = Object.fromEntries(
      fixture.rounds.map((round) => [round.file.batch.id, round.source]),
    );
    this.rows = fixture.rounds.map((round): Batch => {
      const project = this.projects.find((item) => item.id === round.projectId)!;
      const { linearIssue } = round.file.batch;
      return {
        ...structuredClone(round.file.batch),
        projectId: round.projectId,
        title: round.title,
        round: round.round,
        project,
        linearIssueOverride: linearIssue !== project.linearIssue ? linearIssue : undefined,
        author,
        status: "submitted",
        version: 1,
        hash: "prototype",
        createdAt: round.sentAt,
        approvedBy: null,
        approvedAt: null,
        jobId: null,
        result: null,
        events: [{ at: round.sentAt, text: "QA feedback loaded from JSON", actor: author.name }],
      };
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  file(id: string) {
    const round = this.fixture.rounds.find((item) => item.file.batch.id === id);
    if (!round) throw new ApiError("Round not found.", 404);
    return structuredClone(round.file);
  }

  private withIssue(batch: Batch) {
    const projectIssue = this.projects.find((p) => p.id === batch.projectId)?.linearIssue;
    return { ...batch, linearIssue: batch.linearIssueOverride || projectIssue || undefined };
  }

  override async setProjectArchived(id: string, archived: boolean) {
    const project = this.projects.find((item) => item.id === id);
    if (!project) throw new ApiError("Project not found.", 404);
    const next = {
      ...project,
      archivedAt: archived ? project.archivedAt ?? new Date().toISOString() : undefined,
    };
    this.projects = this.projects.map((item) => item.id === id ? next : item);
    return structuredClone(next);
  }

  override async request<T>(path: string, body?: unknown): Promise<T> {
    let result: unknown;
    if (path === "/config") {
      result = { authMode: "local", googleClientId: null, projects: this.projects };
    } else if (path === "/me") {
      result = this.user;
    } else if (path.startsWith("/rounds")) {
      result = this.rows.filter((batch) => !batch.deletedAt).map((batch): Round => {
        const { annotations, ...round } = this.withIssue(batch);
        const priorities = { low: 0, medium: 0, high: 0 };
        for (const item of annotations) priorities[item.priority] += 1;
        return {
          ...round,
          comments: annotations.length,
          pages: new Set(annotations.map((item) => item.capture.path)).size,
          priorities,
        };
      });
    } else if (path === "/projects" || path.startsWith("/projects/")) {
      const input = body as ProjectInput;
      const existing = this.projects.find((project) => project.id === path.split("/")[2]);
      const project: Project = {
        repo: "",
        branch: "",
        baseSha: "",
        breakpoints: structuredClone(defaultBreakpoints),
        ...existing,
        ...input,
        id: existing?.id || crypto.randomUUID(),
        origins: [...new Set([new URL(input.previewUrl).origin, ...(input.origins || [])])],
      };
      this.projects = existing
        ? this.projects.map((item) => item.id === existing.id ? project : item)
        : [...this.projects, project];
      result = project;
    } else if (path.startsWith("/batches/")) {
      const [, , id, action] = path.split("/");
      const batch = this.rows.find((item) => item.id === id);
      if (!batch || (batch.deletedAt && action !== "delete")) {
        throw new ApiError("Round not found.", 404);
      }
      if (action === "delete") {
        batch.deletedAt ||= new Date().toISOString();
        const { id, projectId, deletedAt } = batch;
        return { id, projectId, deletedAt } as T;
      }
      if (action === "linear-issue") {
        const { url } = body as { url: string };
        batch.linearIssueOverride = url || undefined;
      }
      if (action === "approve") {
        batch.status = "approved";
        batch.approvedBy = this.user;
        batch.approvedAt = new Date().toISOString();
        batch.events.push({
          at: batch.approvedAt, text: "Approved in prototype", actor: "You",
        });
      }
      if (action === "json" && !batch.approvedAt) {
        throw new ApiError("Approve this round before preparing an agent handoff.", 409);
      }
      const withIssue = this.withIssue(batch);
      if (action === "json") {
        const file = this.file(id);
        result = { ...file, batch: { ...file.batch, linearIssue: withIssue.linearIssue } };
      } else result = withIssue;
    } else {
      throw new Error("This action is outside the local prototype.");
    }
    return structuredClone(result) as T;
  }
}
