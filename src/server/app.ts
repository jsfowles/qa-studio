import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from "hono/cookie";
import { z } from "zod";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  batchInputSchema,
  projectInputSchema,
  feedbackSchema,
  linearIssueKey,
  linearIssueSchema,
  batchLimit,
  validateBatch,
  type User,
  type Project,
  type BatchInput,
} from "../shared/model.js";
import { batchReport } from "../shared/report.js";
import { settings, loopback, type Env, type Settings } from "./config.js";
import {
  issueToken,
  readToken,
  startVercelAuth,
  verifyGoogle,
  verifyVercel,
  workerTokenMatches,
} from "./auth.js";
import { createStore, Store, StoreError } from "./store.js";
import { JsonRounds, localFiles, blobFiles, summarize, type RoundStore, type PullMatch } from "./rounds.js";

type Options = {
  env?: Env;
  store?: Store | RoundStore | Promise<Store | RoundStore>;
  now?: () => number;
  verifyGoogle?: (credential: string, cfg: Settings) => Promise<User>;
  verifyVercel?: typeof verifyVercel;
};
const vercelAuthPath = "/api/auth/vercel";
const vercelFlowCookie = "qa-studio-vercel-flow";
const vercelSessionCookie = "qa-studio-vercel-session";
const vercelFlow = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  returnTo: z.string(),
});
function vercelReturnUrl(value: unknown, origin: string) {
  const url = typeof value === "string" && value.startsWith("/") && value.length <= 2048
    ? new URL(value, origin) : new URL(origin);
  return url.origin === origin && !url.pathname.startsWith("/api/") ? url : new URL(origin);
}
const exact = z
  .object({
    version: z.number().int().positive(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const lease = z.object({ leaseId: z.string().uuid() });
const idSchema = z.string().uuid();
const publicProject = (p: Project, origin: string): Project => ({
  id: p.id, name: p.name, repo: "", branch: p.branch, baseSha: p.baseSha,
  previewUrl: origin + "/", origins: [origin], breakpoints: p.breakpoints,
});
const archivePath = "/api/cron/archive-rounds";
const githubPageSize = 30;
const githubSearch = z.object({
  total_count: z.number().int().nonnegative(),
  incomplete_results: z.literal(false),
  items: z.array(z.object({
    number: z.number().int().positive(),
    body: z.string().nullable(),
    pull_request: z.object({ html_url: z.string() }).optional(),
  })).max(githubPageSize),
});

async function findPullRequest(repo: string, linearUrl: string, token: string): Promise<PullMatch | null> {
  const issue = linearIssueKey(linearUrl);
  const workspace = new URL(linearUrl).pathname.split("/")[1].toLowerCase();
  const referencesIssue = (body: string | null) => body?.match(/https:\/\/linear\.app\/[^\s<>"'`\])]+/gi)?.some(link =>
    linearIssueKey(link) === issue && new URL(link).pathname.split("/")[1].toLowerCase() === workspace
  );
  async function github(url: URL) {
    const response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("GitHub PR check failed.");
    return response.json();
  }
  const search = new URL("https://api.github.com/search/issues");
  search.searchParams.set("q", `repo:${repo} is:pr in:body "${issue}"`);
  search.searchParams.set("per_page", String(githubPageSize));
  const result = githubSearch.parse(await github(search));
  if (result.total_count !== result.items.length) return null;
  const matches = result.items.filter(({ body, number, pull_request }) =>
    pull_request?.html_url.toLowerCase() === `https://github.com/${repo}/pull/${number}` && referencesIssue(body)
  );
  if (matches.length !== 1) return null;
  const number = matches[0].number, url = `https://github.com/${repo}/pull/${number}`;
  const pull = z.object({
    number: z.literal(number), html_url: z.string(), body: z.string().nullable(),
    merged: z.boolean(), merged_at: z.string().datetime().nullable(),
  }).parse(await github(new URL(`https://api.github.com/repos/${repo}/pulls/${number}`)));
  if (pull.html_url.toLowerCase() !== url || !referencesIssue(pull.body)) return null;
  return { number, url, mergedAt: pull.merged ? pull.merged_at : null };
}

const bearer = (value?: string) =>
  value?.startsWith("Bearer ") ? value.slice(7) : "";
const fail = (
  status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429 | 503,
  message: string,
): never => {
  throw new HTTPException(status, { message });
};

export function createApp(opts: Options = {}) {
  const env = opts.env || process.env;
  const cfg = settings(env),
    now = opts.now || Date.now;
  let store: Promise<Store | RoundStore> | undefined = opts.store
    ? Promise.resolve(opts.store)
    : undefined;
  const storageReady = !cfg.production || Boolean(cfg.dbUrl || cfg.blobToken);
  const getStore = () => {
    if (!cfg.configured || !storageReady)
      fail(503, "QA Studio needs its storage and sign-in configuration.");
    store ||= cfg.blobToken
      ? blobFiles(cfg.blobToken).then((files) => new JsonRounds(files))
      : cfg.dbUrl
        ? createStore({ connectionString: cfg.dbUrl, migrate: false })
        : Promise.resolve(new JsonRounds(localFiles(cfg.dataDir + "/rounds")));
    return store;
  };
  const getWorkerStore = async () => {
    const current = await getStore();
    if (!(current instanceof Store))
      fail(
        503,
        "Agent workers are not enabled. Copy an approved round to your agent.",
      );
    return current as Store;
  };
  const getProjects = async (): Promise<Project[]> => {
    if (!cfg.configured || !storageReady) return cfg.projects;
    const current = await getStore();
    return current instanceof Store
      ? cfg.projects
      : current.projects(cfg.projects);
  };
  const json = async (req: { json: () => Promise<unknown> }) => {
    try {
      return await req.json();
    } catch {
      fail(400, "Expected a JSON request body.");
    }
  };
  const accept = async (input: BatchInput, user: User) => {
    const project = (await getProjects()).find((p) => p.id === input.projectId);
    const current = await getStore();
    if (current instanceof JsonRounds && await current.hasSlot(input.id))
      fail(409, "Use the signed submission link for this round.");
    const scope = user.scope;
    if (scope && scope.projectId !== input.projectId)
      fail(403, "This preview session belongs to another project.");
    const replay = await current.replay(input, user);
    if (replay) {
      if (replay.deletedAt) fail(410, "This round was deleted.");
      if (
        scope &&
        replay.annotations.some(
          (a) => new URL(a.capture.url).origin !== scope.origin,
        )
      )
        fail(403, "This batch belongs to another preview.");
      return replay;
    }
    if (!project) return fail(400, "Unknown project.");
    const { repoName, linearIssue, ...snapshot } = project;
    const invalid = validateBatch(input, project, scope?.origin);
    if (invalid) fail(invalid.status, invalid.message);
    const saved = await current.submit(input, snapshot, user, now());
    if (saved.deletedAt) fail(410, "This round was deleted.");
    return saved;
  };
  const app = new Hono<{ Variables: { user: User } }>();
  const origins = new Set([
    cfg.appOrigin,
    ...cfg.projects.flatMap((p) => p.origins),
  ]);
  const rates = new Map<string, { start: number; count: number }>();
  app.onError((error, c) => {
    if (error instanceof HTTPException)
      return c.json({ error: error.message }, error.status);
    if (error instanceof StoreError)
      return c.json({ error: error.message }, error.status);
    if (error instanceof z.ZodError)
      return c.json(
        {
          error: "The request contains invalid or missing fields.",
          details: error.issues
            .slice(0, 5)
            .map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        400,
      );
    return c.json(
      { error: "QA Studio could not complete this request. Please try again." },
      503,
    );
  });
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: batchLimit,
      onError: (c) =>
        c.json(
          {
            error: "This batch is too large. Use fewer or smaller screenshots.",
          },
          413,
        ),
    }),
  );
  if (cfg.submitOnly) {
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Vary", "Origin");
      const method = c.req.path === "/api/submit" ? "POST" :
        cfg.authenticatedReceiver && c.req.path === "/api/me" ? "GET" : "";
      if (!method || ![method, "OPTIONS"].includes(c.req.method))
        return c.json({ error: "Not found." }, 404);
      if (!cfg.configured || !storageReady || (cfg.production && !cfg.blobToken))
        fail(503, "The submission service is not configured.");
      const current = await getStore();
      if (current instanceof Store) fail(503, "The submission service needs JSON storage.");
      const origin = c.req.header("Origin");
      const projects = await getProjects();
      if (!origin || !projects.some(p => p.origins.includes(origin)))
        fail(403, "This preview origin is not enabled for submissions.");
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Headers", cfg.authenticatedReceiver ? "Authorization, Content-Type" : "Content-Type");
      c.header("Access-Control-Allow-Methods", `${method}, OPTIONS`);
      if (c.req.method === "OPTIONS") return c.body(null, 204);
      const client = c.req.header("x-vercel-forwarded-for") || c.req.header("x-nf-client-connection-ip") || "anonymous";
      const key = createHash("sha256").update(origin + ":" + client).digest("hex"), time = now();
      let rate = rates.get(key);
      if (!rate || time - rate.start >= 60000) {
        rate = { start: time, count: 0 };
        rates.set(key, rate);
      }
      if (++rate.count > 20) fail(429, "Too many submissions. Wait a minute before trying again.");
      if (rates.size > 10000)
        for (const [key, value] of rates) if (time - value.start >= 60000) rates.delete(key);
      if (cfg.authenticatedReceiver) {
        if (cfg.local && !loopback(c.req.url))
          fail(403, "Local sessions only work on this computer.");
        let user: User;
        try {
          user = await readToken(bearer(c.req.header("Authorization")), { ...cfg, projects });
        } catch {
          return fail(401, "Connect to QA Studio again. Your drafts are kept.");
        }
        if (!user.email || user.scope?.origin !== origin)
          fail(403, "Use a verified QA Studio connection for this preview.");
        c.set("user", user);
      }
      return next();
    });
    if (cfg.authenticatedReceiver) app.get("/api/me", c => c.json(c.get("user")));
    app.post("/api/submit", async c => {
      const input = batchInputSchema.strict().parse(await json(c.req));
      const origin = c.req.header("Origin")!;
      const user: User = cfg.authenticatedReceiver ? c.get("user") : {
        id: `guest:${input.id}`, name: "Preview reviewer", email: "", role: "author",
        scope: { projectId: input.projectId, origin },
      };
      const batch = await accept(input, user);
      return c.json({ id: batch.id, projectId: batch.projectId, title: batch.title,
        annotationIds: batch.annotations.map(a => a.id), createdAt: batch.createdAt, round: batch.round }, 201);
    });
    return app;
  }
  const localSlots = cfg.local && !cfg.production && !cfg.blobToken;
  const localSlotPath = "/api/local-submissions/";
  const localSignature = (method: string, path: string, expiry: string) =>
    createHmac("sha256", cfg.secret).update(JSON.stringify([method, path, expiry])).digest("hex");
  const localSign = async (key: string, expiresAt: number) => {
    const path = localSlotPath + key.split("/").pop()!.replace(/\.json$/, "");
    const makeUrl = (method: string) => {
      const url = new URL(path, cfg.appOrigin);
      url.searchParams.set("expires", String(expiresAt));
      url.searchParams.set("signature", localSignature(method, path, String(expiresAt)));
      return url.href;
    };
    return { getUrl: makeUrl("GET"), putUrl: makeUrl("PUT") };
  };
  if (localSlots) app.on(["OPTIONS", "GET", "PUT"], localSlotPath + ":id", async c => {
    const origin = c.req.header("Origin"), method = c.req.method === "OPTIONS"
      ? c.req.header("Access-Control-Request-Method") : c.req.method;
    const expiry = c.req.query("expires") || "", signature = c.req.query("signature") || "";
    if (!origin || !loopback(c.req.url) || !["PUT", "GET"].includes(method || "") ||
      !/^[0-9]{13}$/.test(expiry) || Number(expiry) <= now() || !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(localSignature(method!, c.req.path, expiry))))
      return fail(403, "This submission link is invalid or expired.");
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin");
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Methods", method + ", OPTIONS");
    c.header("Access-Control-Allow-Headers", "Content-Type, X-Content-Type, X-Vercel-Blob-Access, X-Api-Version");
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    const current = await getStore();
    if (!(current instanceof JsonRounds)) return fail(503, "Local submission storage is not configured.");
    const id = idSchema.parse(c.req.param("id"));
    if (method === "GET") return c.body(await current.localUpload(id, origin), 200, { "Content-Type": "application/json" });
    if (c.req.header("Content-Type")?.split(";")[0] !== "application/json") return fail(400, "Use a JSON submission.");
    const text = await c.req.text();
    if (Buffer.byteLength(text) > batchLimit) return fail(413, "The round is too large.");
    await current.localUpload(id, origin, text);
    return c.json({ id }, 201);
  });
  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Vary", "Origin");
    const origin = c.req.header("Origin");
    const authPath = c.req.path.startsWith("/api/auth/");
    const allowed =
      !origin ||
      origins.has(origin) ||
      (!authPath &&
        (await getProjects()).some((p) => p.origins.includes(origin)));
    if (origin && (!allowed || (authPath && origin !== cfg.appOrigin)))
      fail(403, "This origin is not allowed.");
    if (origin) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Headers", "Authorization, Content-Type");
      c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    }
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    const token = bearer(c.req.header("Authorization"));
    const who = token
      ? createHash("sha256").update(token).digest("hex")
      : c.req.header("x-nf-client-connection-ip") || "anonymous";
    const key = `${authPath ? "auth" : "api"}:${who}`,
      time = now();
    let rate = rates.get(key);
    if (!rate || time - rate.start >= 60000) {
      rate = { start: time, count: 0 };
      rates.set(key, rate);
    }
    if (++rate.count > (authPath ? 20 : 300))
      fail(429, "Too many requests. Wait a minute before trying again.");
    if (rates.size > 10000)
      for (const [key, value] of rates)
        if (time - value.start >= 60000) rates.delete(key);
    if (c.req.path === "/api/config" && !token) return next();
    if (!cfg.configured || !storageReady)
      fail(503, "QA Studio needs its storage and sign-in configuration.");
    if (c.req.path === archivePath && c.req.method === "GET") {
      if (!workerTokenMatches(token, env.CRON_SECRET || "")) fail(401, "Archive check authentication required.");
      return next();
    }
    if (c.req.path === "/api/preview") return next();
    if (authPath) {
      const vercelCallback = c.req.method === "GET" && c.req.path === `${vercelAuthPath}/callback`;
      if (!vercelCallback && origin !== cfg.appOrigin)
        fail(403, "Sign in from the QA Studio app.");
      return next();
    }
    if (c.req.path.startsWith("/api/worker/")) {
      if (!workerTokenMatches(token, cfg.workerToken))
        fail(401, "Worker authentication required.");
      return next();
    }
    if (!token) fail(401, "Sign in to QA Studio.");
    if (cfg.local && !loopback(c.req.url))
      fail(403, "Local sessions only work on this computer.");
    try {
      const user = await readToken(token, { ...cfg, projects: await getProjects() });
      if (cfg.vercelOAuth !== user.id.startsWith("vercel:"))
        fail(401, "Your sign-in method changed. Sign in again.");
      c.set("user", user);
    } catch {
      fail(401, "Your session expired. Sign in again.");
    }
    const scope = c.get("user").scope;
    if (scope) {
      if (origin && origin !== scope.origin)
        fail(403, "This preview session belongs to another origin.");
      if (
        c.req.path === "/api/connect" ||
        /\/(approve|start|handoff|delete|restore|linear-issue)$/.test(c.req.path)
      )
        fail(403, "This action requires the QA Studio inbox.");
    }
    return next();
  });
  app.get("/api/config", async (c) => {
    const user = c.get("user");
    const projects = user ? await getProjects() : [];
    const visible = user?.scope
      ? projects.filter(p => p.id === user.scope!.projectId).map(({ repoName, linearIssue, ...project }) => project)
      : projects;
    const store = user && !user.scope && visible.length ? await getStore() : null;
    return c.json({
      authMode: !cfg.configured || !storageReady ? "unconfigured" : cfg.local ? "local" : cfg.protectedMode ? "protected" : cfg.vercelOAuth ? "vercel-oauth" : "google",
      googleClientId: cfg.vercelOAuth ? null : cfg.googleClientId || null,
      submitUrl: cfg.submitUrl || undefined,
      storageSubmissions: Boolean(cfg.configured && storageReady && !cfg.submitOnly && !cfg.protectedMode &&
        (cfg.blobToken || localSlots) && (await getStore()) instanceof JsonRounds),
      authenticatedSubmitUrl: cfg.submitSessionSecret.length >= 32 ? cfg.authenticatedSubmitUrl || undefined : undefined,
      projects: store && !(store instanceof Store) ? await store.withProjectArchives(visible) : visible,
    });
  });
  app.get("/api/preview", async (c) => {
    const id = c.req.query("project"), origin = c.req.query("origin");
    if (!id || !origin || (c.req.header("Origin") && c.req.header("Origin") !== origin))
      fail(400,"Preview settings need the current project and origin.");
    const project = (await getProjects()).find(p=>p.id === id && p.origins.includes(origin!));
    if (!project) fail(404,"Preview settings not found.");
    return c.json(publicProject(project!, origin!));
  });
  app.post("/api/auth/local", async (c) => {
    if (
      !cfg.local ||
      cfg.production ||
      !loopback(c.req.url) ||
      !loopback(c.req.header("Origin") || "")
    )
      fail(403, "Local sign-in is disabled.");
    const { persona } = z
      .object({ persona: z.enum(["author", "reviewer"]) })
      .strict()
      .parse(await json(c.req));
    const user: User =
      persona === "reviewer"
        ? {
            id: "local:reviewer",
            name: "Reviewer",
            email: "reviewer@local.test",
            role: "reviewer",
          }
        : {
            id: "local:author",
            name: "Author",
            email: "author@local.test",
            role: "author",
          };
    return c.json({ token: await issueToken(user, cfg), user });
  });
  app.post("/api/auth/protected", async (c) => {
    if (!cfg.protectedMode) fail(403, "Protected workspace sessions are disabled.");
    // This mode relies on Vercel Authentication protecting every deployment.
    // It grants shared workspace access, without claiming a personal identity.
    const user: User = { id: "protected:workspace", name: "Team member", email: "", role: "reviewer" };
    return c.json({ token: await issueToken(user, cfg), user });
  });
  const googlePath = "/api/auth/google";
  const googleCookie = "qa-studio-google-session";
  const googleOptions = { httpOnly: true, sameSite: "Lax" as const, secure: cfg.appOrigin.startsWith("https:"), path: googlePath };
  const googleEnabled = Boolean(cfg.googleClientId && !cfg.local && !cfg.protectedMode && !cfg.vercelOAuth);
  app.post(googlePath, async (c) => {
    if (!googleEnabled)
      fail(403, "Google sign-in is not configured.");
    const { credential } = z
      .object({ credential: z.string().min(1).max(20000) })
      .strict()
      .parse(await json(c.req));
    let user: User;
    try {
      user = await (opts.verifyGoogle || verifyGoogle)(credential, cfg);
    } catch {
      fail(401, "Sign in with a verified company Google account.");
    }
    const token = await issueToken(user!, cfg);
    setCookie(c, googleCookie, token, googleOptions);
    return c.json({ token, user: user! });
  });
  app.post(`${googlePath}/session`, async (c) => {
    if (!googleEnabled) return c.json({ token: null });
    const cookie = getCookie(c, googleCookie);
    const token = cookie ?? bearer(c.req.header("Authorization"));
    if (token === "signed-out") return c.json({ token: null });
    if (token) {
      try {
        const user = await readToken(token, cfg);
        if (user.id.startsWith("google:") && !user.scope && user.email.endsWith("@" + cfg.googleDomain)) {
          if (!cookie) setCookie(c, googleCookie, token, googleOptions);
          return c.json({ token, user });
        }
      } catch { /* An expired browser session requires a fresh sign-in. */ }
    }
    return c.json({ token: null });
  });
  app.post(`${googlePath}/logout`, (c) => {
    // Other tabs can hold an earlier eight-hour bearer until it expires.
    setCookie(c, googleCookie, "signed-out", { ...googleOptions, maxAge: 8 * 60 * 60 });
    return c.body(null, 204);
  });
  if (cfg.vercelOAuth) {
    const provider = {
      clientId: cfg.vercelClientId,
      clientSecret: cfg.vercelClientSecret,
      redirectUri: cfg.appOrigin + vercelAuthPath + "/callback",
      domain: cfg.vercelDomain,
      reviewers: cfg.reviewers,
    };
    const cookie = { httpOnly: true, sameSite: "Lax" as const, secure: cfg.appOrigin.startsWith("https:"), path: vercelAuthPath };
    app.post(`${vercelAuthPath}/start`, async (c) => {
      const body = await c.req.parseBody();
      const back = vercelReturnUrl(body.returnTo, cfg.appOrigin);
      const { url, state, nonce, verifier } = startVercelAuth(provider);
      await setSignedCookie(c, vercelFlowCookie, JSON.stringify({
        state, nonce, verifier, returnTo: back.pathname + back.search + back.hash,
      }), cfg.secret, { ...cookie, maxAge: 600 });
      return c.redirect(url, 303);
    });
    app.get(`${vercelAuthPath}/callback`, async (c) => {
      const value = await getSignedCookie(c, cfg.secret, vercelFlowCookie);
      deleteCookie(c, vercelFlowCookie, cookie);
      const flow = value ? vercelFlow.parse(JSON.parse(value)) : null;
      const back = vercelReturnUrl(flow?.returnTo, cfg.appOrigin);
      const code = c.req.query("code");
      if (flow && code && c.req.query("state") === flow.state) {
        try {
          const user = await (opts.verifyVercel || verifyVercel)(code, flow, provider);
          const token = await issueToken(user, cfg);
          setCookie(c, vercelSessionCookie, token, cookie);
          back.searchParams.set("vercelSignIn", "complete");
          return c.redirect(back.href, 303);
        } catch { /* Return to the sign-in page without provider details. */ }
      }
      back.searchParams.set("vercelSignIn", "failed");
      return c.redirect(back.href, 303);
    });
    app.post(`${vercelAuthPath}/session`, async (c) => {
      const token = getCookie(c, vercelSessionCookie);
      if (token) {
        try {
          const user = await readToken(token, cfg);
          if (user.id.startsWith("vercel:") && !user.scope) return c.json({ token, user });
        } catch { /* An invalid callback session requires a fresh sign-in. */ }
      }
      return c.json({ token: null });
    });
    app.post(`${vercelAuthPath}/logout`, (c) => {
      deleteCookie(c, vercelSessionCookie, cookie);
      return c.body(null, 204);
    });
  }
  app.get("/api/me", (c) => c.json(c.get("user")));
  app.post("/api/projects", async (c) => {
    if (c.req.header("Origin") !== cfg.appOrigin || c.get("user").scope)
      fail(403, "Create projects from QA Studio.");
    const input = projectInputSchema.strict().parse(await json(c.req));
    const current = await getStore();
    if (current instanceof Store)
      fail(409, "Use JSON storage to manage projects in QA Studio.");
    return c.json(
      await (current as RoundStore).createProject(input, c.get("user")),
      201,
    );
  });
  app.post("/api/projects/:id", async (c) => {
    if (c.req.header("Origin") !== cfg.appOrigin || c.get("user").scope)
      fail(403,"Update projects from QA Studio.");
    const current = await getStore();
    if (current instanceof Store) fail(409,"Use JSON storage to manage projects in QA Studio.");
    const input = projectInputSchema.strict().parse(await json(c.req));
    return c.json(await (current as RoundStore).updateProject(idSchema.parse(c.req.param("id")),input,c.get("user")));
  });
  app.post("/api/projects/:id/archive", async (c) => {
    const user = c.get("user");
    if (c.req.header("Origin") !== cfg.appOrigin || user.role !== "reviewer" || user.scope)
      fail(403, "Archive projects as a reviewer from QA Studio.");
    const id = z.string().min(1).max(80).parse(c.req.param("id"));
    const { archived } = z.object({ archived: z.boolean() }).strict().parse(await json(c.req));
    const current = await getStore();
    if (current instanceof Store) return fail(409, "Use JSON storage to archive projects in QA Studio.");
    const project = (await getProjects()).find((p) => p.id === id);
    if (!project) return fail(404, "Project not found.");
    return c.json(await current.setProjectArchived(project, archived, user, now()));
  });
  app.post("/api/connect", async (c) => {
    const user = c.get("user");
    if (c.req.header("Origin") !== cfg.appOrigin || user.scope)
      fail(403, "Connect previews from the QA Studio inbox.");
    const { inline, storage, resume, ...scope } = z
      .object({
        projectId: z.string().min(1).max(80),
        origin: z.string().url(),
        inline: z.literal(true).optional(),
        storage: z.literal(true).optional(),
        resume: idSchema.optional(),
      })
      .strict()
      .parse(await json(c.req));
    const project = (await getProjects()).find(p => p.id === scope.projectId && p.origins.includes(scope.origin));
    if (!project) return fail(400, "This preview origin is not allowed for the project.");
    if ((inline || storage) && !user.email)
      return fail(403, "Sign in with a verified account before connecting this preview.");
    if ((resume && !storage) || (inline && storage))
      return fail(400, "Choose one submission connection.");
    const previewUser: User = { ...user, role: "author", scope };
    if (storage) {
      const current = await getStore();
      if (!(current instanceof JsonRounds) || (!cfg.blobToken && !localSlots))
        return fail(503, "Private submission storage is not configured.");
      const grant = await current.reserve(project, previewUser, now(), resume, localSlots ? localSign : undefined);
      return c.json({ ...grant, project: publicProject(grant.project, scope.origin) });
    }
    if (inline && (!cfg.authenticatedSubmitUrl || cfg.submitSessionSecret.length < 32))
      fail(503, "The authenticated submission receiver is not configured.");
    const token = await issueToken(previewUser, inline ? { ...cfg, secret: cfg.submitSessionSecret } : cfg);
    return c.json({ token });
  });
  app.get("/api/batches", async (c) => {
    const user = c.get("user"),
      projectId = c.req.query("project");
    if (user.scope && projectId && projectId !== user.scope.projectId)
      fail(403, "This preview session belongs to another project.");
    return c.json(
      await (
        await getStore()
      ).list(user, user.scope?.projectId || projectId, now()),
    );
  });
  app.get(archivePath, async c => {
    if (!cfg.githubToken || !cfg.githubRepos.length) return fail(503, "Configure GitHub before running the archive check.");
    const current = await getStore();
    if (!(current instanceof JsonRounds)) return fail(503, "The archive check requires JSON round storage.");
    return c.json(await current.syncPullRequests(cfg.githubRepos, (repo, issue) => findPullRequest(repo, issue, cfg.githubToken)));
  });
  app.get("/api/rounds", async (c) => {
    const user = c.get("user");
    const store = await getStore();
    const rounds = store instanceof JsonRounds
      ? await store.summaries(user)
      : (await store.list(user, user.scope?.projectId, now())).map(summarize);
    return c.json(rounds);
  });
  app.post("/api/batches", async (c) => {
    const input = batchInputSchema.strict().parse(await json(c.req));
    return c.json(await accept(input, c.get("user")), 201);
  });
  app.get("/api/batches/:id", async (c) => {
    const user = c.get("user"),
      batch = await (
        await getStore()
      ).get(idSchema.parse(c.req.param("id")), user, now());
    if (batch.deletedAt) fail(404, "Round not found.");
    if (
      user.scope &&
      (batch.projectId !== user.scope.projectId ||
        batch.annotations.some(
          (a) => new URL(a.capture.url).origin !== user.scope!.origin,
        ))
    )
      fail(403, "This batch belongs to another preview.");
    return c.json(batch);
  });
  app.post("/api/batches/:id/unarchive", async c => {
    if (c.req.header("Origin") !== cfg.appOrigin) return fail(403, "Restore archived rounds from QA Studio.");
    const current = await getStore();
    if (!(current instanceof JsonRounds)) return fail(409, "This store does not archive rounds.");
    return c.json(await current.restoreArchived(idSchema.parse(c.req.param("id")), c.get("user")));
  });
  app.post("/api/batches/:id/delete", async (c) => {
    const user = c.get("user");
    if (user.role !== "reviewer" || user.scope)
      fail(403, "Only reviewers can delete rounds.");
    const store = await getStore();
    const { id, projectId, deletedAt } = await store.remove(idSchema.parse(c.req.param("id")), user, now());
    return c.json({ id, projectId, deletedAt });
  });
  app.post("/api/batches/:id/linear-issue", async (c) => {
    const user = c.get("user");
    if (c.req.header("Origin") !== cfg.appOrigin || user.role !== "reviewer" || user.scope)
      fail(403, "Only reviewers can change a round’s Linear issue in QA Studio.");
    const { url } = z.object({ url: linearIssueSchema }).strict().parse(await json(c.req));
    const current = await getStore();
    if (current instanceof Store) fail(409, "Use JSON storage to change a round’s Linear issue.");
    return c.json(await (current as RoundStore).setLinearIssue(idSchema.parse(c.req.param("id")), url, user));
  });
  app.post("/api/batches/:id/approve", async (c) => {
    const input = exact.parse(await json(c.req));
    return c.json(
      await (
        await getStore()
      ).approve(
        idSchema.parse(c.req.param("id")),
        c.get("user"),
        input.version,
        input.hash,
        now(),
      ),
    );
  });
  app.get("/api/batches/:id/json", async (c) => {
    const user = c.get("user");
    if (user.scope || user.role !== "reviewer")
      fail(403, "Only reviewers can prepare agent handoffs.");
    const batch = await (
      await getStore()
    ).get(idSchema.parse(c.req.param("id")), user, now());
    if (batch.deletedAt) fail(404, "Round not found.");
    if (!batch.approvedAt)
      fail(409, "Approve this round before preparing an agent handoff.");
    return c.json(
      feedbackSchema.parse({
        format: "qa-studio",
        version: 1,
        exportedAt: new Date(now()).toISOString(),
        project: batch.project,
        batch: {
          id: batch.id,
          projectId: batch.projectId,
          title: batch.title,
          linearIssue: batch.linearIssue,
          annotations: batch.annotations,
        },
      }),
    );
  });
  app.post("/api/batches/:id/start", async (c) => {
    const input = exact.parse(await json(c.req));
    const batch = await (
      await getWorkerStore()
    ).get(idSchema.parse(c.req.param("id")), c.get("user"), now());
    if (!batch.project.repo || !batch.project.branch || !batch.project.baseSha)
      fail(
        409,
        "Copy this approved round to your agent and choose its code checkout there.",
      );
    return c.json(
      await (
        await getWorkerStore()
      ).start(
        idSchema.parse(c.req.param("id")),
        c.get("user"),
        input.version,
        input.hash,
        now(),
      ),
      202,
    );
  });
  app.get("/api/batches/:id/handoff", async (c) => {
    const batch = await (
      await getStore()
    ).get(idSchema.parse(c.req.param("id")), c.get("user"), now());
    if (batch.deletedAt) fail(404, "Round not found.");
    if (!batch.approvedAt)
      fail(409, "Approve this batch before preparing an agent handoff.");
    return c.json({ text: batchReport(batch) });
  });
  app.post("/api/worker/claim", async (c) => {
    const input = z
      .object({
        workerId: z.string().min(1).max(120),
        projectIds: z.array(z.string().min(1).max(80)).min(1).max(100),
      })
      .strict()
      .parse(await json(c.req));
    const job = await (
      await getWorkerStore()
    ).claim(input.workerId, input.projectIds, now());
    return c.json({ job });
  });
  app.post("/api/worker/jobs/:id/heartbeat", async (c) => {
    const input = lease.strict().parse(await json(c.req));
    return c.json(
      await (
        await getWorkerStore()
      ).heartbeat(idSchema.parse(c.req.param("id")), input.leaseId, now()),
    );
  });
  app.post("/api/worker/jobs/:id/started", async (c) => {
    const input = lease
      .extend({ threadId: z.string().min(1).max(200) })
      .strict()
      .parse(await json(c.req));
    return c.json(
      await (
        await getWorkerStore()
      ).started(
        idSchema.parse(c.req.param("id")),
        input.leaseId,
        input.threadId,
        now(),
      ),
    );
  });
  app.post("/api/worker/jobs/:id/result", async (c) => {
    const input = lease
      .extend({
        status: z.enum(["completed", "failed", "needs_attention"]),
        summary: z.string().min(1).max(16000),
        threadId: z.string().min(1).max(200).optional(),
        exitCode: z.number().int().optional(),
      })
      .strict()
      .parse(await json(c.req));
    return c.json(
      await (
        await getWorkerStore()
      ).result(idSchema.parse(c.req.param("id")), input.leaseId, input, now()),
    );
  });
  app.notFound((c) => c.json({ error: "Not found." }, 404));
  return app;
}
