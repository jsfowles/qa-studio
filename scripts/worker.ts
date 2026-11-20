import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpath, readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { hostname, tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { batchReport } from "../src/shared/report";
import { batchHash, repoKey, type Job } from "../src/server/store";
import type { Project } from "../src/shared/model";

const exec = promisify(execFile);
type Git = (args: string[], cwd: string) => Promise<string>;
const git: Git = async (args, cwd) =>
  (
    await exec("git", args, { cwd, timeout: 10000, maxBuffer: 1000000 })
  ).stdout.trim();
export async function checkCheckout(
  project: Project,
  dirs: Record<string, string>,
  readGit: Git = git
) {
  const path = dirs[project.id];
  if (!path)
    throw new Error(`No checkout is configured for project ${project.id}.`);
  const cwd = await realpath(resolve(path));
  if (
    (await realpath(await readGit(["rev-parse", "--show-toplevel"], cwd))) !==
    cwd
  )
    throw new Error("The configured path must be the repository root.");
  if (
    repoKey(await readGit(["remote", "get-url", "origin"], cwd)) !==
    repoKey(project.repo)
  )
    throw new Error(
      "The checkout repository does not match the approved project."
    );
  if ((await readGit(["branch", "--show-current"], cwd)) !== project.branch)
    throw new Error("The checkout branch does not match the approved batch.");
  if ((await readGit(["rev-parse", "HEAD"], cwd)) !== project.baseSha)
    throw new Error(
      "The checkout revision changed. Review the new revision before starting an agent."
    );
  if (await readGit(["status", "--porcelain", "--untracked-files=normal"], cwd))
    throw new Error(
      "The checkout contains unsaved work. Use a clean, reviewed task checkout."
    );
  return cwd;
}
export type RunResult = {
  status: "completed" | "failed" | "needs_attention";
  summary: string;
  threadId?: string;
  exitCode?: number;
};
export type ExecOpts = {
  cwd: string;
  prompt: string;
  binary: string;
  signal: AbortSignal;
  onThread: (id: string) => Promise<void>;
  images?: string[];
};
export async function executeCodex(opts: ExecOpts): Promise<RunResult> {
  // Do not pass service credentials into the child agent's environment.
  const names = [
    "PATH",
    "HOME",
    "USER",
    "SHELL",
    "TMPDIR",
    "LANG",
    "TERM",
    "CODEX_HOME",
    "XDG_CONFIG_HOME",
  ];
  const env = Object.fromEntries(
    names.flatMap((name) =>
      process.env[name] ? [[name, process.env[name]]] : []
    )
  );
  const child = spawn(
    opts.binary,
    [
      "exec",
      "--json",
      "--color",
      "never",
      "--sandbox",
      "workspace-write",
      "-c",
      'approval_policy="never"',
      "-C",
      opts.cwd,
      ...(opts.images || []).flatMap((path) => ["--image", path]),
      "-",
    ],
    { cwd: opts.cwd, env, stdio: ["pipe", "pipe", "pipe"], signal: opts.signal }
  );
  let failure: Error | undefined,
    threadId: string | undefined,
    summary = "",
    completed = false,
    failed = false;
  const closed = new Promise<number | null>((resolveClose) => {
    child.once("error", (error) => {
      failure = error;
      resolveClose(null);
    });
    child.once("close", resolveClose);
  });
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const kill = () => {
    child.kill("SIGTERM");
    killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
    killTimer.unref();
  };
  opts.signal.addEventListener("abort", kill, { once: true });
  child.stderr.resume(); // Raw child logs may contain workspace details; do not send them to the shared inbox.
  child.stdin.on("error", () => {});
  child.stdin.end(opts.prompt);
  try {
    for await (const line of createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    })) {
      if (line.length > 1000000)
        throw new Error("Codex returned an oversized event.");
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        event.type === "thread.started" &&
        typeof event.thread_id === "string"
      ) {
        if (threadId && threadId !== event.thread_id)
          throw new Error("Codex reported a different thread for this run.");
        if (!threadId) {
          threadId = event.thread_id;
          await opts.onThread(threadId);
        }
      }
      if (
        event.type === "item.completed" &&
        event.item &&
        typeof event.item === "object"
      ) {
        const item = event.item as Record<string, unknown>;
        if (item.type === "agent_message" && typeof item.text === "string")
          summary = item.text.slice(-16000);
      }
      if (event.type === "turn.completed") completed = true;
      if (event.type === "turn.failed" || event.type === "error") failed = true;
    }
  } catch (error) {
    failure = error as Error;
    kill();
  }
  const exitCode = await closed;
  opts.signal.removeEventListener("abort", kill);
  if (killTimer) clearTimeout(killTimer);
  if (opts.signal.aborted || failure)
    return {
      status: "needs_attention",
      summary: threadId
        ? "The worker lost confirmation of this run. Check the Codex thread before retrying."
        : "The worker could not confirm an agent start. Check the worker before retrying.",
      ...(threadId ? { threadId } : {}),
      ...(exitCode === null ? {} : { exitCode }),
    };
  if (exitCode === 0 && completed && !failed && threadId && summary)
    return { status: "completed", summary, threadId, exitCode };
  return {
    status: exitCode === 0 && !failed ? "needs_attention" : "failed",
    summary:
      summary ||
      "Codex did not report a successful completed turn. Check the worker and its Codex session.",
    ...(threadId ? { threadId } : {}),
    ...(exitCode === null ? {} : { exitCode }),
  };
}
export type WorkerClient = {
  request<T>(path: string, body: unknown): Promise<T>;
};
class WorkerError extends Error {
  constructor(public status: number) {
    super(`Worker API rejected the request (${status}).`);
  }
}
export function client(base: string, token: string): WorkerClient {
  const origin = new URL(base);
  if (
    origin.protocol !== "https:" &&
    !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)
  )
    throw new Error("The worker needs HTTPS outside localhost.");
  return {
    async request<T>(path: string, body: unknown): Promise<T> {
      const response = await fetch(new URL(`/api/worker${path}`, origin), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new WorkerError(response.status);
      return data as T;
    },
  };
}
export function checkApproval(job: Job) {
  const batch = job.batch;
  if (
    !batch.approvedAt ||
    !batch.approvedBy ||
    batch.jobId !== job.id ||
    batch.id !== job.batchId ||
    batch.status !== "queued"
  )
    throw new Error("This job does not contain an approved queued batch.");
  const input = {
    id: batch.id,
    projectId: batch.projectId,
    title: batch.title,
    annotations: batch.annotations,
  };
  if (batchHash(input, batch.project, batch.author.id) !== batch.hash)
    throw new Error("The approved batch hash does not match its feedback.");
}
export async function runJob(
  job: Job,
  api: WorkerClient,
  opts: {
    dirs: Record<string, string>;
    binary: string;
    execute?: typeof executeCodex;
    checkout?: typeof checkCheckout;
    heartbeatMs?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }
) {
  const abort = new AbortController();
  let lost = false,
    beat = false;
  const stop = () => abort.abort();
  opts.signal?.addEventListener("abort", stop, { once: true });
  if (opts.signal?.aborted) abort.abort();
  const heartbeat = async () => {
    if (beat) return;
    beat = true;
    try {
      await api.request(`/jobs/${job.id}/heartbeat`, { leaseId: job.leaseId });
    } catch {
      lost = true;
      abort.abort();
    } finally {
      beat = false;
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  let imagesDir: string | undefined;
  const timeout = setTimeout(() => abort.abort(), opts.timeoutMs || 30 * 60000);
  timeout.unref();
  try {
    checkApproval(job);
    await heartbeat();
    if (lost) throw new Error("The job lease could not be verified.");
    timer = setInterval(heartbeat, opts.heartbeatMs || 20000);
    timer.unref();
    const cwd = await (opts.checkout || checkCheckout)(
      job.batch.project,
      opts.dirs
    );
    if (abort.signal.aborted)
      throw new Error("The job lease expired during checkout verification.");
    const images: string[] = [],
      captions: string[] = [];
    for (const [index, note] of job.batch.annotations.entries()) {
      if (!note.screenshot) continue;
      const match =
        /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(
          note.screenshot
        );
      if (!match)
        throw new Error("An approved image has an unsupported format.");
      imagesDir ||= await mkdtemp(join(tmpdir(), "qa-studio-images-"));
      const path = join(
        imagesDir,
        `comment-${index + 1}.${match[1] === "jpeg" ? "jpg" : match[1]}`
      );
      await writeFile(path, Buffer.from(match[2], "base64"), {
        mode: 0o600,
        flag: "wx",
      });
      images.push(path);
      captions.push(
        `Image ${images.length}: comment ${index + 1}; ${note.screenshotNote}`
      );
    }
    const result = await (opts.execute || executeCodex)({
      cwd,
      images,
      binary: opts.binary,
      prompt:
        batchReport(job.batch) +
        (captions.length
          ? "\n\n## Supplied images\n" + captions.join("\n")
          : ""),
      signal: abort.signal,
      onThread: async (threadId) => {
        await api.request(`/jobs/${job.id}/started`, {
          leaseId: job.leaseId,
          threadId,
        });
      },
    });
    if (lost)
      throw new Error(
        "The worker lost its lease. The run must be checked before retrying."
      );
    await api.request(`/jobs/${job.id}/result`, {
      leaseId: job.leaseId,
      ...result,
    });
  } catch (error) {
    abort.abort();
    // Never automatically launch a second process after an uncertain response.
    await api
      .request(`/jobs/${job.id}/result`, {
        leaseId: job.leaseId,
        status: "needs_attention",
        summary: (error instanceof Error
          ? error.message
          : "Worker needs attention."
        ).slice(0, 16000),
      })
      .catch(() => {});
  } finally {
    if (timer) clearInterval(timer);
    clearTimeout(timeout);
    opts.signal?.removeEventListener("abort", stop);
    if (imagesDir) await rm(imagesDir, { recursive: true, force: true });
  }
}
export async function tick(
  api: WorkerClient,
  workerId: string,
  opts: Parameters<typeof runJob>[2]
) {
  const { job } = await api.request<{ job: Job | null }>("/claim", {
    workerId,
    projectIds: Object.keys(opts.dirs),
  });
  if (!job) return false;
  await runJob(job, api, opts);
  return true;
}
async function main() {
  const base = process.env.APP_URL || "http://127.0.0.1:4318";
  let token = process.env.QA_WORKER_TOKEN || "";
  if (
    !token &&
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname)
  ) {
    const local = JSON.parse(
      await readFile(resolve(".data/local-secrets.json"), "utf8")
    );
    token = local.worker || "";
  }
  if (token.length < 32)
    throw new Error("Configure QA_WORKER_TOKEN before starting the worker.");
  const dirs: Record<string, string> = JSON.parse(
    process.env.QA_WORKTREES_JSON || "{}"
  );
  if (
    !Object.keys(dirs).length ||
    Object.values(dirs).some((v) => typeof v !== "string")
  )
    throw new Error(
      "Configure QA_WORKTREES_JSON with the reviewed project checkout paths."
    );
  const api = client(base, token),
    workerId = `${hostname()}:${randomUUID()}`;
  const binary =
    process.env.QA_CODEX_BIN ||
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
  let stopped = false;
  const abort = new AbortController();
  process.once("SIGINT", () => {
    stopped = true;
    abort.abort();
  });
  process.once("SIGTERM", () => {
    stopped = true;
    abort.abort();
  });
  console.log(
    "QA worker is waiting for explicitly approved and started batches."
  );
  while (!stopped) {
    try {
      await tick(api, workerId, { dirs, binary, signal: abort.signal });
    } catch (error) {
      if (error instanceof WorkerError && [401, 403].includes(error.status))
        throw new Error(
          "Worker authentication failed. Check QA_WORKER_TOKEN before restarting."
        );
      console.error("Worker connection failed. No new agent was started.");
    }
    if (!stopped)
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(timer);
          abort.signal.removeEventListener("abort", finish);
          done();
        };
        const timer = setTimeout(finish, 5000);
        abort.signal.addEventListener("abort", finish, { once: true });
      });
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Worker could not start."
    );
    process.exitCode = 1;
  });
