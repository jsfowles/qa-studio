import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import { verifyVercel } from "../src/server/auth";
import { mkdtemp, rm, writeFile, realpath, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { createStore, type Store, type Job } from "../src/server/store";
import { settings } from "../src/server/config";
import { JsonRounds, localFiles, blobFiles, summarize } from "../src/server/rounds";
import {
  parseFeedback,
  annotationSchema,
  appliesAt,
} from "../src/shared/model";
import type {
  Annotation,
  Batch,
  BatchInput,
  Project,
  Round,
  StorageConnection,
} from "../src/shared/model";
import {
  checkCheckout,
  runJob,
  executeCodex,
  tick,
  type WorkerClient,
} from "../scripts/worker";

vi.mock("@vercel/blob", async importOriginal => {
  const blob = await importOriginal<typeof import("@vercel/blob")>();
  return { ...blob, issueSignedToken: vi.fn(blob.issueSignedToken) };
});

const origin = "http://127.0.0.1:4318",
  preview = "http://127.0.0.1:8001";
const workerToken = "test-worker-token-with-at-least-32-characters";
const defaultProject: Project = {
  id: "example-site",
  name: "Example site",
  repo: "git@github.com:example/site.git",
  branch: "feature/review",
  baseSha: "1111111111111111111111111111111111111111",
  previewUrl: preview + "/example/",
  origins: [preview, "https://preview.example.com"],
  breakpoints: [
    { id: "mobile", label: "Mobile", min: 0, max: 768 },
    { id: "tablet", label: "Tablet", min: 768, max: 1100 },
    { id: "desktop", label: "Desktop", min: 1100, max: null },
  ],
};
const other: Project = {
  ...structuredClone(defaultProject),
  id: "other-project",
  name: "Other project",
};
const env = {
  NODE_ENV: "test",
  QA_LOCAL_AUTH: "1",
  APP_URL: origin,
  QA_SESSION_SECRET: "test-session-secret-with-at-least-32-characters",
  QA_WORKER_TOKEN: workerToken,
  QA_PROJECTS_JSON: JSON.stringify([defaultProject, other]),
};
let store: Store,
  app: ReturnType<typeof createApp>,
  author: string,
  reviewer: string,
  clock = Date.now();
async function request(
  path: string,
  token?: string,
  body?: unknown,
  from = origin,
  target = app,
) {
  return target.request(`${origin}/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Origin: from,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function body<T>(response: Promise<Response> | Response, status = 200): Promise<T> {
  const res = await response;
  const data = await res.json();
  expect(res.status, JSON.stringify(data)).toBe(status);
  return data as T;
}
function annotation(): Annotation {
  const at = new Date(clock).toISOString();
  return {
    id: randomUUID(),
    comment: "Move the title down 2px at this breakpoint.",
    priority: "high",
    marks: [],
    screenshot: null,
    screenshotNote: "Not captured.",
    createdAt: at,
    capture: {
      url: preview + "/example/?qaStudio=1",
      path: "/example/",
      title: "Example page",
      selector: "main h1",
      fullPath: "html > body > main > h1",
      element: "h1: Example page",
      text: "Example page",
      classes: "title",
      rect: { x: 30, y: 180, width: 330, height: 90 },
      point: { x: 100, y: 200 },
      viewport: {
        width: 390,
        height: 844,
        dpr: 2,
        scrollX: 0,
        scrollY: 0,
        userAgent: "QA fixture",
      },
      breakpoint: { ...defaultProject.breakpoints[0] },
      styles: { "font-size": "32px", padding: "12px 16px" },
      parent: null,
      nearby: "Example byline",
      pseudos: [],
      capturedAt: at,
      revision: defaultProject.baseSha,
      source: null,
    },
  };
}
function input(): BatchInput {
  return {
    id: randomUUID(),
    projectId: defaultProject.id,
    title: "Review fixture",
    annotations: [annotation()],
  };
}
async function submitted(draft = input()) {
  return body<Batch>(request("/batches", author, draft), 201);
}
async function approved(draft = input()) {
  const batch = await submitted(draft);
  return body<Batch>(
    request(`/batches/${batch.id}/approve`, reviewer, {
      version: batch.version,
      hash: batch.hash,
    }),
  );
}
async function queued(draft = input()) {
  const batch = await approved(draft);
  return body<Batch>(
    request(`/batches/${batch.id}/start`, reviewer, {
      version: batch.version,
      hash: batch.hash,
    }),
    202,
  );
}
const worker: WorkerClient = {
  async request<T>(path: string, value: unknown) {
    const payload =
      path === "/claim"
        ? { projectIds: [defaultProject.id], ...(value as object) }
        : value;
    const res = await request(`/worker${path}`, workerToken, payload);
    const data = await res.json();
    if (!res.ok) throw new Error(`Worker API ${res.status}`);
    return data as T;
  },
};
beforeEach(async () => {
  clock = Date.now();
  store = await createStore();
  app = createApp({ env, store, now: () => clock });
  author = (
    await body<{ token: string }>(
      request("/auth/local", undefined, { persona: "author" }),
    )
  ).token;
  reviewer = (
    await body<{ token: string }>(
      request("/auth/local", undefined, { persona: "reviewer" }),
    )
  ).token;
});
afterEach(async () => {
  await store.close();
});

describe("Authentication and preview connection", () => {
  test("restores a verified Google session on Studio and saves its email with a scoped submission", async () => {
    const host = "https://qa.example.com";
    const user = { id: "google:reviewer", email: "reviewer@example.com", name: "Reviewer", role: "reviewer" } as const;
    const target = createApp({ env: {
      ...env, NODE_ENV: "production", APP_URL: host, QA_GOOGLE_CLIENT_ID: "client",
      QA_GOOGLE_DOMAIN: "example.com", QA_REVIEWERS: user.email, DATABASE_URL: "postgres://fixture",
    }, store, verifyGoogle: async () => user });
    expect(await body(request("/config", undefined, undefined, host, target))).toMatchObject({ authMode: "google", googleClientId: "client" });
    const login = await request("/auth/google", undefined, { credential: "fixture" }, host, target);
    const cookie = login.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toContain("Path=/api/auth/google");
    const firstParty = { Origin: host, Cookie: cookie.split(";")[0] };
    const session = await target.request(host + "/api/auth/google/session", { method: "POST", headers: firstParty });
    const saved = await session.json() as { token: string; user: typeof user };
    expect(saved.user).toEqual(user);
    const fromPreview = await target.request(host + "/api/auth/google/session", {
      method: "POST", headers: { ...firstParty, Origin: preview },
    });
    expect(fromPreview.status).toBe(403);
    const adopt = await request("/auth/google/session", saved.token, {}, host, target);
    expect(adopt.headers.get("set-cookie")).toContain("HttpOnly");
    const grant = await body<{ token: string }>(request("/connect", saved.token, {
      projectId: defaultProject.id, origin: preview,
    }, host, target));
    expect(await (await request("/auth/google/session", grant.token, {}, host, target)).json()).toEqual({ token: null });
    const round = await body<Batch>(request("/batches", grant.token, input(), preview, target), 201);
    expect((await body<Batch>(request("/batches/" + round.id, saved.token, undefined, host, target))).author.email).toBe(user.email);
    const logout = await target.request(host + "/api/auth/google/logout", { method: "POST", headers: firstParty });
    expect(logout.headers.get("set-cookie")).toContain("signed-out");
  });
  test("a stale Studio tab follows the active Google account and cannot restore a signed-out session", async () => {
    const host = "https://qa.example.com";
    const target = createApp({ env: {
      ...env, NODE_ENV: "production", APP_URL: host, QA_GOOGLE_CLIENT_ID: "client",
      QA_GOOGLE_DOMAIN: "example.com", QA_REVIEWERS: "alice@example.com", DATABASE_URL: "postgres://fixture",
    }, store, verifyGoogle: async name => ({ id: "google:" + name, email: name + "@example.com", name, role: "author" }) });
    const login = (name: string) => request("/auth/google", undefined, { credential: name }, host, target);
    const alice = await (await login("alice")).json() as { token: string };
    const bob = await login("bob");
    const bobCookie = bob.headers.get("set-cookie")!.split(";")[0];
    const headers = { Origin: host, Cookie: bobCookie, Authorization: "Bearer " + alice.token };
    const refresh = await target.request(host + "/api/auth/google/session", { method: "POST", headers });
    expect(await refresh.json()).toMatchObject({ user: { email: "bob@example.com" } });
    expect(refresh.headers.get("set-cookie")).toBeNull();
    const logout = await target.request(host + "/api/auth/google/logout", { method: "POST", headers });
    const signedOut = logout.headers.get("set-cookie")!.split(";")[0];
    const restore = await target.request(host + "/api/auth/google/session", { method: "POST", headers: { ...headers, Cookie: signedOut } });
    expect(await restore.json()).toEqual({ token: null });
    expect(restore.headers.get("set-cookie")).toBeNull();
    expect((await login("bob")).headers.get("set-cookie")).not.toContain("signed-out");
  });
  test("uses a verified company email and the matching Vercel subject", async () => {
    const keys = await generateKeyPair("RS256");
    const opts = { clientId: "fixture", clientSecret: "fixture", redirectUri: "https://qa.example.com/api/auth/vercel/callback",
      domain: "mangomint.com", reviewers: new Set(["manager@mangomint.com"]) };
    const token = await new SignJWT({ nonce: "sign-in" }).setProtectedHeader({ alg: "RS256" })
      .setSubject("account").setIssuer("https://vercel.com").setAudience(opts.clientId).setExpirationTime("5m").sign(keys.privateKey);
    const profile = { sub: "account", name: "Reviewer", email: "person@mangomint.com", email_verified: true };
    const signIn = (overrides: Partial<typeof profile>, nonce = "sign-in") => verifyVercel("code", { nonce, verifier: "verifier" }, opts, {
      jwks: async () => keys.publicKey,
      fetch: async (url) => String(url).endsWith("/token")
        ? Response.json({ id_token: token, access_token: "fixture" })
        : Response.json({ ...profile, ...overrides }),
    });
    expect(await signIn({})).toEqual({ id: "vercel:account", email: profile.email, name: profile.name, role: "author" });
    expect((await signIn({ email: "Manager@mangomint.com" })).role).toBe("reviewer");
    for (const invalid of [{ email_verified: false }, { sub: "other" }, { email: "person@mangomint.com.example" }])
      await expect(signIn(invalid)).rejects.toThrow();
    await expect(signIn({}, "incorrect")).rejects.toThrow();
  });
  test("Vercel sign-in preserves the preview handoff and requires matching callback state", async () => {
    const host = "https://qa.example.com";
    const path = "/api/auth/vercel";
    const returnTo = "/connect?project=example-site&state=preview-flow&inline=1";
    const user = { id: "vercel:test-user", name: "Reviewer", email: "reviewer@example.com", role: "reviewer" } as const;
    const verifyVercel = vi.fn(async () => user);
    const target = createApp({ env: {
      ...env, NODE_ENV: "production", APP_URL: host, QA_AUTH_MODE: "vercel-oauth",
      QA_VERCEL_CLIENT_ID: "client", QA_VERCEL_CLIENT_SECRET: "secret", QA_VERCEL_DOMAIN: "example.com",
      QA_REVIEWERS: user.email, QA_GOOGLE_CLIENT_ID: "old-client", DATABASE_URL: "postgres://fixture",
    }, store, verifyVercel });
    const start = (to: string, from = host) => target.request(host + path + "/start", {
      method: "POST", headers: { Origin: from }, body: new URLSearchParams({ returnTo: to }),
    });
    const cookieFrom = (res: Response, name: string) => res.headers.getSetCookie().find((line) => line.startsWith(name + "="))!.split(";")[0];
    expect((await start(returnTo, "https://other.example")).status).toBe(403);
    expect(await body(request("/config", undefined, undefined, host, target))).toMatchObject({ authMode: "vercel-oauth" });
    await body(request("/auth/google", undefined, { credential: "old-token" }, host, target), 403);
    const initial = await start(returnTo);
    expect(initial.status).toBe(303);
    const authorize = new URL(initial.headers.get("location")!);
    expect(authorize.origin).toBe("https://vercel.com");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    const flowCookie = cookieFrom(initial, "qa-studio-vercel-flow");
    const callback = (state: string, cookie = flowCookie) => target.request(
      `${host}${path}/callback?code=fixture&state=${state}`, { headers: { Cookie: cookie } },
    );
    const denied = await callback("wrong-state");
    expect(denied.headers.get("location")).toBe(host + returnTo + "&vercelSignIn=failed");
    expect(verifyVercel).not.toHaveBeenCalled();
    const signedIn = await callback(authorize.searchParams.get("state")!);
    expect(signedIn.headers.get("location")).toBe(host + returnTo + "&vercelSignIn=complete");
    const session = await body<{ token: string; user: typeof user }>(Promise.resolve(target.request(host + path + "/session", {
      method: "POST", headers: { Origin: host, Cookie: cookieFrom(signedIn, "qa-studio-vercel-session") },
    })));
    expect(session.user).toEqual(user);
    const reused = await target.request(host + path + "/session", {
      method: "POST", headers: { Origin: host, Cookie: cookieFrom(signedIn, "qa-studio-vercel-session") },
    });
    expect(await reused.json()).toEqual(session);
    expect(await body(request("/me", session.token, undefined, host, target))).toEqual(user);
    const cookie = signedIn.headers.getSetCookie().find(line => line.startsWith("qa-studio-vercel-session="))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    const grant = await body<{ token: string }>(request("/connect", session.token, {
      projectId: defaultProject.id, origin: preview,
    }, host, target));
    const saved = await body<Batch>(request("/batches", grant.token, input(), preview, target), 201);
    expect(saved.author).toMatchObject({ id: user.id, email: user.email });
    await body(request("/auth/vercel/session", session.token, {}, preview, target), 403);
    expect(await body(request("/auth/vercel/session", grant.token, {}, host, target))).toEqual({ token: null });
    const logout = await target.request(host + path + "/logout", {
      method: "POST", headers: { Origin: host, Cookie: cookie.split(";")[0] },
    });
    expect(logout.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
    expect(await body(request("/auth/vercel/session", session.token, {}, host, target))).toEqual({ token: null });
    const external = await start("//other.example");
    const externalState = new URL(external.headers.get("location")!).searchParams.get("state")!;
    expect((await callback(externalState, cookieFrom(external, "qa-studio-vercel-flow"))).headers.get("location"))
      .toBe(host + "/?vercelSignIn=complete");
  });
  test("requires sign-in and rejects unknown origins", async () => {
    await body(request("/batches"), 401);
    await body(
      request("/batches", author, undefined, "https://evil.example"),
      403,
    );
    await body(
      request("/auth/local", undefined, { persona: "reviewer" }, preview),
      403,
    );
    await body(request("/worker/claim", author, { workerId: "fixture" }), 401);
  });
  test("local auth fails closed in production and when hosted", async () => {
    for (const hosted of [
      { NODE_ENV: "production" },
      { NETLIFY: "true" },
      { VERCEL: "1" },
    ]) {
      const prod = createApp({
        env: { ...env, ...hosted, APP_URL: "https://qa.example.com" },
        store,
      });
      const config = await body<{ authMode: string }>(
        request(
          "/config",
          undefined,
          undefined,
          "https://qa.example.com",
          prod,
        ),
      );
      expect(config.authMode).toBe("unconfigured");
      await body(
        request(
          "/auth/local",
          undefined,
          { persona: "reviewer" },
          "https://qa.example.com",
          prod,
        ),
        503,
      );
    }
    const configured = createApp({
      env: {
        ...env,
        NODE_ENV: "production",
        APP_URL: "https://qa.example.com",
        DATABASE_URL: "postgres://unused",
        QA_GOOGLE_CLIENT_ID: "fixture-google-client",
        QA_GOOGLE_DOMAIN: "example.com",
        QA_REVIEWERS: "reviewer@example.com",
      },
      store,
    });
    await body(
      request(
        "/auth/local",
        undefined,
        { persona: "reviewer" },
        "https://qa.example.com",
        configured,
      ),
      403,
    );
    expect(() =>
      settings({
        ...env,
        QA_PROJECTS_JSON: JSON.stringify([
          { ...defaultProject, origins: ["https://example.com/path"] },
        ]),
      }),
    ).toThrow();
  });
  test("shared protected sessions require explicit Vercel mode and preserve scoped preview limits", async () => {
    const host = "https://qa.example.com";
    const cfg = { ...env, NODE_ENV: "production", VERCEL: "1", QA_AUTH_MODE: "vercel", APP_URL: host, BLOB_READ_WRITE_TOKEN: "fixture-private-store" };
    const target = createApp({ env: cfg, store });
    const config = await body<{authMode: string}>(request("/config", undefined, undefined, host, target));
    expect(config.authMode).toBe("protected");
    const session = await body<{token: string; user: {name: string; role: string}}>(request("/auth/protected", undefined, {}, host, target));
    expect(session.user).toMatchObject({name: "Team member", role: "reviewer"});
    await body(request("/auth/protected", undefined, {}, preview, target), 403);
    await body(request("/auth/local", undefined, {persona: "reviewer"}, host, target), 403);
    const grant = await body<{token: string}>(request("/connect", session.token, {projectId: defaultProject.id, origin: preview}, host, target));
    const me = await body<{role: string}>(request("/me", grant.token, undefined, preview, target));
    expect(me.role).toBe("author");
    await body(request("/connect", grant.token, {projectId: defaultProject.id, origin: preview}, preview, target), 403);
    const disabled = createApp({env: {...cfg, QA_AUTH_MODE: "", QA_GOOGLE_CLIENT_ID: "fixture", QA_GOOGLE_DOMAIN: "example.com", QA_REVIEWERS: "reviewer@example.com"}, store});
    await body(request("/me", session.token, undefined, host, disabled), 401);
    await body(request("/auth/protected", undefined, {}, host, disabled), 403);
    expect(settings({...cfg, VERCEL: ""}).protectedMode).toBe(false);
  });
  test("preview token cannot approve, start, hand off, connect again, or cross origin/project", async () => {
    const { token } = await body<{ token: string }>(
      request("/connect", reviewer, {
        projectId: defaultProject.id,
        origin: preview,
      }),
    );
    const me = await body<{ role: string; scope: unknown }>(
      request("/me", token, undefined, preview),
    );
    expect(me.role).toBe("author");
    expect(me.scope).toEqual({ projectId: defaultProject.id, origin: preview });
    const own = input();
    const batch = await body<Batch>(
      request("/batches", token, own, preview),
      201,
    );
    for (const action of ["approve", "start"])
      await body(
        request(
          `/batches/${batch.id}/${action}`,
          token,
          { version: 1, hash: batch.hash },
          preview,
        ),
        403,
      );
    await body(
      request(`/batches/${batch.id}/handoff`, token, undefined, preview),
      403,
    );
    await body(
      request(
        "/connect",
        token,
        { projectId: defaultProject.id, origin: preview },
        preview,
      ),
      403,
    );
    await body(
      request("/batches", token, { ...input(), projectId: other.id }, preview),
      403,
    );
    const otherOrigin = input();
    otherOrigin.annotations[0].capture.url =
      "https://preview.example.com/example/";
    await body(request("/batches", token, otherOrigin, preview), 403);
    await body(request("/me", token, undefined, origin), 403);
    await body(
      request("/batches?project=" + other.id, token, undefined, preview),
      403,
    );
    const another = await body<Batch>(
      request("/batches", reviewer, { ...input(), projectId: other.id }),
      201,
    );
    await body(
      request(`/batches/${another.id}`, token, undefined, preview),
      403,
    );
    await body(
      request("/connect", reviewer, {
        projectId: defaultProject.id,
        origin: "https://evil.example",
      }),
      400,
    );
  });
});

describe("Immutable submission and approval", () => {
  test("accepts the original approval hash for a fixed submission", async () => {
    const draft = input();
    draft.id = "10000000-0000-4000-8000-000000000001";
    const note = draft.annotations[0];
    note.id = "10000000-0000-4000-8000-000000000002";
    note.createdAt = "2026-01-01T00:00:00.000Z";
    note.capture.capturedAt = note.createdAt;
    const batch = await submitted(draft);
    const hash = "8b3da7e010c972b703aa4970b8470d3907d710307b5a574e404774761443deee";
    expect(batch.hash).toBe(hash);
    const approval = await body<Batch>(request(`/batches/${batch.id}/approve`, reviewer, { version: 1, hash }));
    expect(approval.status).toBe("approved");
  });
  test("saving a batch never starts or queues an agent, and exact retries are idempotent", async () => {
    const draft = input();
    const one = await body<Batch>(request("/batches", author, draft), 201);
    const two = await body<Batch>(request("/batches", author, draft), 201);
    expect(one.id).toBe(two.id);
    expect(one.hash).toBe(two.hash);
    expect(two.events).toHaveLength(1);
    expect(two.status).toBe("submitted");
    expect(two.jobId).toBeNull();
    expect(
      (
        await worker.request<{ job: Job | null }>("/claim", {
          workerId: "fixture",
        })
      ).job,
    ).toBeNull();
    draft.annotations[0].comment = "Changed after submission";
    await body(request("/batches", author, draft), 409);
    await body(
      request("/batches", reviewer, {
        ...draft,
        annotations: [one.annotations[0]],
      }),
      403,
    );
  });
  test("rejects invalid page origins, paths, and breakpoint scopes", async () => {
    const bad = input();
    bad.annotations[0].capture.url = "https://evil.example/example/";
    await body(request("/batches", author, bad), 400);
    const mismatch = input();
    mismatch.annotations[0].capture.path = "/wrong";
    await body(request("/batches", author, mismatch), 400);
    const bp = input();
    bp.annotations[0].capture.viewport.width = 1200;
    await body(request("/batches", author, bp), 400);
    const unknown = input();
    unknown.projectId = "missing";
    await body(request("/batches", author, unknown), 400);
  });
  test("requires a captured revision and rejects drafts from a previous project revision", async () => {
    const legacy = input();
    delete legacy.annotations[0].capture.revision;
    const missing = await body<{ error: string }>(
      request("/batches", author, legacy),
      400,
    );
    expect(missing.error).toContain("Choose the element again");
    const moved = {
      ...structuredClone(defaultProject),
      baseSha: "b".repeat(40),
    };
    const updated = createApp({
      env: { ...env, QA_PROJECTS_JSON: JSON.stringify([moved]) },
      store,
      now: () => clock,
    });
    const stale = input();
    const rejected = await body<{ error: string }>(
      request("/batches", author, stale, origin, updated),
      400,
    );
    expect(rejected.error).toContain("older or unknown preview revision");
    const fresh = input();
    fresh.annotations[0].capture.revision = moved.baseSha;
    const saved = await body<Batch>(
      request("/batches", author, fresh, origin, updated),
      201,
    );
    expect(saved.project.baseSha).toBe(moved.baseSha);
    expect(saved.annotations[0].capture.revision).toBe(moved.baseSha);
  });
  test("lost-response receipt survives a registry revision change without another insert or queue", async () => {
    const draft = input();
    const saved = await body<Batch>(request("/batches", author, draft), 201);
    const moved = {
      ...structuredClone(defaultProject),
      baseSha: "b".repeat(40),
    };
    const updated = createApp({
      env: { ...env, QA_PROJECTS_JSON: JSON.stringify([moved]) },
      store,
      now: () => clock,
    });
    const replay = await body<Batch>(
      request("/batches", author, draft, origin, updated),
      201,
    );
    expect(replay).toEqual(saved);
    expect(replay.project.baseSha).toBe(defaultProject.baseSha);
    expect(replay.jobId).toBeNull();
    const list = await body<Batch[]>(
      request("/batches", author, undefined, origin, updated),
    );
    expect(list).toHaveLength(1);
    await body(request("/batches", reviewer, draft, origin, updated), 403);
    await body(
      request(
        "/batches",
        author,
        { ...draft, title: "Changed after saving" },
        origin,
        updated,
      ),
      409,
    );
    await body(
      request(
        "/batches",
        author,
        { ...draft, id: randomUUID() },
        origin,
        updated,
      ),
      400,
    );
    expect(
      (
        await worker.request<{ job: Job | null }>("/claim", {
          workerId: "fixture",
        })
      ).job,
    ).toBeNull();
  });
  test("only reviewers approve the exact hash and only an approved batch can queue", async () => {
    const batch = await submitted();
    const exact = { version: 1, hash: batch.hash };
    await body(request(`/batches/${batch.id}/approve`, author, exact), 403);
    await body(request(`/batches/${batch.id}/start`, author, exact), 403);
    await body(request(`/batches/${batch.id}/start`, reviewer, exact), 409);
    await body(request(`/batches/${batch.id}/handoff`, reviewer), 409);
    await body(
      request(`/batches/${batch.id}/approve`, reviewer, {
        ...exact,
        hash: "0".repeat(64),
      }),
      409,
    );
    await body(
      request(`/batches/${batch.id}/approve`, reviewer, {
        ...exact,
        version: 2,
      }),
      409,
    );
    const ready = await body<Batch>(
      request(`/batches/${batch.id}/approve`, reviewer, exact),
    );
    expect(ready.status).toBe("approved");
    expect(ready.approvedBy?.name).toBe("Reviewer");
    const report = await body<{ text: string }>(
      request(`/batches/${batch.id}/handoff`, reviewer),
    );
    expect(report.text).toContain("Mobile only");
    expect(report.text).toContain("font-size: 32px");
    expect(report.text).toContain(defaultProject.baseSha);
    const [a, b] = await Promise.all([
      body<Batch>(request(`/batches/${batch.id}/start`, reviewer, exact), 202),
      body<Batch>(request(`/batches/${batch.id}/start`, reviewer, exact), 202),
    ]);
    expect(a.jobId).toBe(b.jobId);
    const claim = await worker.request<{ job: Job }>("/claim", {
      workerId: "fixture",
    });
    expect(claim.job.id).toBe(a.jobId);
    expect(
      (
        await worker.request<{ job: Job | null }>("/claim", {
          workerId: "fixture-two",
        })
      ).job,
    ).toBeNull();
    await worker.request(`/jobs/${claim.job.id}/result`, {
      leaseId: claim.job.leaseId,
      status: "needs_attention",
      summary: "Fixture ends without an agent.",
    });
  });
});

describe("Worker leases and genuine execution evidence", () => {
  test("expired and mismatched leases cannot record completion or relaunch", async () => {
    const batch = await queued();
    const { job } = await worker.request<{ job: Job }>("/claim", {
      workerId: "fixture",
    });
    await body(
      request(`/worker/jobs/${job.id}/heartbeat`, workerToken, {
        leaseId: randomUUID(),
      }),
      409,
    );
    await body(
      request(`/worker/jobs/${job.id}/result`, workerToken, {
        leaseId: job.leaseId,
        status: "completed",
        summary: "A false completion.",
      }),
      409,
    );
    await worker.request(`/jobs/${job.id}/started`, {
      leaseId: job.leaseId,
      threadId: "fixture-thread",
    });
    clock += 61000;
    const stale = await body<Batch>(request(`/batches/${batch.id}`, reviewer));
    expect(stale.status).toBe("needs_attention");
    expect(
      (
        await worker.request<{ job: Job | null }>("/claim", {
          workerId: "other",
        })
      ).job,
    ).toBeNull();
    await body(
      request(`/worker/jobs/${job.id}/result`, workerToken, {
        leaseId: job.leaseId,
        status: "completed",
        summary: "Late completion.",
      }),
      409,
    );
    const after = await body<Batch>(request(`/batches/${batch.id}`, reviewer));
    expect(after.status).toBe("needs_attention");
    expect(after.result?.summary).toContain("disconnected");
  });
  test("checkout checks reject wrong branches, revisions and unsaved work", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-checkout-"));
    try {
      const results: Record<string, string> = {
        "rev-parse --show-toplevel": dir,
        "remote get-url origin": defaultProject.repo,
        "branch --show-current": defaultProject.branch,
        "rev-parse HEAD": defaultProject.baseSha,
        "status --porcelain --untracked-files=normal": "",
      };
      const read = async (args: string[]) => results[args.join(" ")] || "";
      expect(
        await checkCheckout(defaultProject, { [defaultProject.id]: dir }, read),
      ).toBe(await realpath(dir));
      results["branch --show-current"] = "wrong";
      await expect(
        checkCheckout(defaultProject, { [defaultProject.id]: dir }, read),
      ).rejects.toThrow("branch");
      results["branch --show-current"] = defaultProject.branch;
      results["rev-parse HEAD"] = "a".repeat(40);
      await expect(
        checkCheckout(defaultProject, { [defaultProject.id]: dir }, read),
      ).rejects.toThrow("revision");
      results["rev-parse HEAD"] = defaultProject.baseSha;
      results["status --porcelain --untracked-files=normal"] = " M source.ts";
      await expect(
        checkCheckout(defaultProject, { [defaultProject.id]: dir }, read),
      ).rejects.toThrow("unsaved");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test("approved job reaches a real child process and records its thread and completed turn", async () => {
    const draft = input();
    draft.annotations[0].screenshot =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1cAAAAASUVORK5CYII=";
    const batch = await queued(draft);
    let imagePath = "";
    const dir = await mkdtemp(join(tmpdir(), "qa-fake-codex-"));
    const binary = join(dir, "codex-fixture");
    try {
      await writeFile(
        binary,
        `#!/usr/bin/env node
let prompt='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>prompt+=chunk);process.stdin.on('end',()=>{if(!prompt.includes('Approve')&&!prompt.includes('Approval:'))process.exit(2);for(const event of [{type:'thread.started',thread_id:'fixture-codex-thread'},{type:'item.completed',item:{type:'agent_message',text:'Fixture finished. No website code was changed.'}},{type:'turn.completed'}])process.stdout.write(JSON.stringify(event)+'\\n');});
`,
        { mode: 0o700 },
      );
      expect(
        await tick(worker, "fixture-executable", {
          dirs: { [defaultProject.id]: dir },
          binary,
          execute: async (opts) => {
            expect(opts.images).toHaveLength(1);
            imagePath = opts.images![0];
            expect((await readFile(imagePath)).length).toBeGreaterThan(0);
            return executeCodex(opts);
          },
          checkout: async () => dir,
        }),
      ).toBe(true);
      const result = await body<Batch>(
        request(`/batches/${batch.id}`, reviewer),
      );
      expect(result.status).toBe("completed");
      await expect(readFile(imagePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(result.result?.threadId).toBe("fixture-codex-thread");
      expect(result.result?.summary).toContain("No website code");
      expect(
        result.events.some((e) => e.text.includes("Codex started thread")),
      ).toBe(true);
      expect(
        await tick(worker, "fixture-executable", {
          dirs: { [defaultProject.id]: dir },
          binary,
        }),
      ).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test("tampered approval never launches an executor", async () => {
    await queued();
    const { job } = await worker.request<{ job: Job }>("/claim", {
      workerId: "fixture",
    });
    job.batch.annotations[0].comment = "Changed after approval";
    let launched = false;
    await runJob(job, worker, {
      dirs: {},
      binary: "unused",
      execute: async () => {
        launched = true;
        return { status: "completed", summary: "Invalid fixture" };
      },
    });
    expect(launched).toBe(false);
    expect(
      (await body<Batch>(request(`/batches/${job.batchId}`, reviewer))).status,
    ).toBe("needs_attention");
  });
});

describe("Company worker routing", () => {
  test("unsupported projects stay queued and SSH/HTTPS aliases serialize one checkout", async () => {
    const alias = { ...other, repo: "https://github.com/example/site.git" };
    const routed = createApp({
      env: {
        ...env,
        QA_PROJECTS_JSON: JSON.stringify([defaultProject, alias]),
      },
      store,
      now: () => clock,
    });
    const current = app;
    app = routed;
    try {
      const first = await queued();
      const secondDraft = input();
      secondDraft.projectId = alias.id;
      const second = await queued(secondDraft);
      const empty = await worker.request<{ job: Job | null }>("/claim", {
        workerId: "unsupported",
        projectIds: ["not-configured"],
      });
      expect(empty.job).toBeNull();
      expect(
        (await body<Batch>(request(`/batches/${second.id}`, reviewer))).status,
      ).toBe("queued");
      const claims = await Promise.all([
        worker.request<{ job: Job | null }>("/claim", {
          workerId: "one",
          projectIds: [defaultProject.id, alias.id],
        }),
        worker.request<{ job: Job | null }>("/claim", {
          workerId: "two",
          projectIds: [defaultProject.id, alias.id],
        }),
      ]);
      expect(claims.filter((c) => c.job)).toHaveLength(1);
      const job = claims.find((c) => c.job)!.job!;
      expect([first.id, second.id]).toContain(job.batchId);
      await worker.request(`/jobs/${job.id}/started`, {
        leaseId: job.leaseId,
        threadId: "serialized-fixture",
      });
      expect(
        (
          await worker.request<{ job: Job | null }>("/claim", {
            workerId: "three",
            projectIds: [defaultProject.id, alias.id],
          })
        ).job,
      ).toBeNull();
      await worker.request(`/jobs/${job.id}/result`, {
        leaseId: job.leaseId,
        status: "completed",
        summary: "Fixture finished.",
        threadId: "serialized-fixture",
        exitCode: 0,
      });
      expect(
        (
          await worker.request<{ job: Job | null }>("/claim", {
            workerId: "four",
            projectIds: [defaultProject.id, alias.id],
          })
        ).job,
      ).not.toBeNull();
    } finally {
      app = current;
    }
  });
  test("uncertain prior run blocks the same destination from automatically starting again", async () => {
    await queued();
    const { job } = await worker.request<{ job: Job }>("/claim", {
      workerId: "first",
    });
    await queued();
    clock += 61000;
    expect(
      (
        await worker.request<{ job: Job | null }>("/claim", {
          workerId: "second",
        })
      ).job,
    ).toBeNull();
    expect(
      (await body<Batch>(request(`/batches/${job.batchId}`, reviewer))).status,
    ).toBe("needs_attention");
  });
});

describe("Portable JSON", () => {
  test("reads older feedback without exporting Git metadata", () => {
    const draft = input();
    const file = parseFeedback(
      JSON.stringify({
        format: "qa-studio",
        version: 1,
        exportedAt: new Date(clock).toISOString(),
        project: defaultProject,
        batch: draft,
      }),
    );
    expect(file.project).not.toHaveProperty("repo");
    expect(file.project).not.toHaveProperty("branch");
    expect(file.project).not.toHaveProperty("baseSha");
    expect(file.batch.annotations[0].capture).not.toHaveProperty("revision");
    expect(file.batch.annotations[0].capture.styles).toEqual(
      draft.annotations[0].capture.styles,
    );
    expect(file.batch.annotations[0].comment).toBe(
      draft.annotations[0].comment,
    );
  });
});

describe("Portable review targets and attachments", () => {
  test("keeps scopes, new shapes, anchors, and video through approval handoff", async () => {
    const draft = input(),
      item = draft.annotations[0];
    item.targets = { breakpoints: ["mobile", "desktop"], min: 320, max: 1440 };
    item.video = "https://example.com/recording";
    item.screenshot = "data:image/jpeg;base64,/9j/";
    item.imageType = "upload";
    item.screenshotNote = "Uploaded reference image.";
    item.marks = (["line", "circle"] as const).map((kind) => ({
      id: randomUUID(),
      kind,
      color: "red",
      points: [
        { x: 40, y: 190 },
        { x: 90, y: 220 },
      ],
      anchors: [{ selector: item.capture.selector, rect: item.capture.rect }],
    }));
    const batch = await approved(draft);
    expect(batch.annotations[0].targets).toEqual(item.targets);
    expect(batch.annotations[0].video).toBe(item.video);
    expect(batch.annotations[0].marks).toEqual(item.marks);
    const report = await body<{ text: string }>(
      request(`/batches/${batch.id}/handoff`, reviewer),
    );
    expect(report.text).toContain("Mobile, Desktop · 320-1440px");
    expect(report.text).toContain("Recording: https://example.com/recording");
    expect(report.text).toContain("Element anchors:");
    expect(report.text).toContain("Screenshot: Uploaded reference image");
    expect(report.text).not.toContain("Screenshot: Attached DOM rendering");
    expect(report.text).toContain("Markup 2: circle");
  });
  test("preserves legacy scope and rejects unsafe recordings or invalid target ranges", () => {
    const old = annotationSchema.parse(annotation());
    expect(old.targets).toBeUndefined();
    expect(appliesAt(old, 390, defaultProject.breakpoints[0])).toBe(true);
    expect(appliesAt(old, 1200, defaultProject.breakpoints[2])).toBe(false);
    expect(
      annotationSchema.safeParse({ ...old, video: "javascript:alert(1)" })
        .success,
    ).toBe(false);
    expect(
      annotationSchema.safeParse({
        ...old,
        targets: { breakpoints: [], min: 100 },
      }).success,
    ).toBe(false);
    expect(
      annotationSchema.safeParse({
        ...old,
        targets: { breakpoints: ["mobile"], min: 900, max: 400 },
      }).success,
    ).toBe(false);
    const scoped = {
      ...old,
      targets: {
        breakpoints: ["mobile", "desktop"] as ("mobile" | "desktop")[],
        min: 360,
        max: 1400,
      },
    };
    expect(appliesAt(scoped, 320, defaultProject.breakpoints[0])).toBe(false);
    expect(appliesAt(scoped, 390, defaultProject.breakpoints[0])).toBe(true);
    expect(appliesAt(scoped, 1000, defaultProject.breakpoints[1])).toBe(false);
    expect(appliesAt(scoped, 1401, defaultProject.breakpoints[2])).toBe(false);
  });
});

test("deleted database rounds stay hidden and cannot start", async () => {
  const draft = input();
  const first = await body<Batch>(request("/batches", author, draft), 201);
  await body(request(`/batches/${first.id}/delete`, author, {}), 403);
  const deleted = await body<Batch>(request(`/batches/${first.id}/delete`, reviewer, {}));
  expect(deleted.deletedAt).toBeTruthy();
  expect(await body(request("/rounds", reviewer))).toEqual([]);
  expect(await body(request("/rounds?includeDeleted=1", reviewer))).toEqual([]);
  await body(request(`/batches/${first.id}`, reviewer), 404);
  await body(request(`/batches/${first.id}`, author), 404);
  await body(request("/batches", author, draft), 404);
  const exact = {version: first.version, hash: first.hash};
  await body(request(`/batches/${first.id}/approve`, reviewer, exact), 404);
  await body(request(`/batches/${first.id}/start`, reviewer, exact), 404);
  await body(request(`/batches/${first.id}/restore`, reviewer, {}), 404);
  const next = await body<Batch>(request("/batches", author, input()), 201);
  const nextExact = { version: next.version, hash: next.hash };
  await body(request(`/batches/${next.id}/approve`, reviewer, nextExact));
  await body(request(`/batches/${next.id}/start`, reviewer, nextExact), 202);
  await body(request(`/batches/${next.id}/delete`, reviewer, {}), 409);
});


describe("Anonymous submission service", () => {
  test("accepts scoped feedback once and exposes no inbox or reviewer actions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-anon-"));
    try {
      const rounds = new JsonRounds(localFiles(dir));
      const who = {id:"reviewer",name:"Reviewer",email:"reviewer@local.test",role:"reviewer" as const};
      const project = await rounds.createProject({name:"Anonymous test",previewUrl:preview},who);
      const target = createApp({env:{...env,QA_MODE:"submit",QA_PROJECTS_JSON:undefined},store:rounds});
      const draft = {...input(),projectId:project.id};delete draft.annotations[0].capture.revision;
      const preflight = await target.request(origin+"/api/submit",{method:"OPTIONS",headers:{Origin:preview,"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"content-type"}});
      expect(preflight.status).toBe(204);expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(preview);
      expect(preflight.headers.get("Access-Control-Allow-Credentials")).toBeNull();
      const receipt = await body<Record<string,unknown>>(request("/submit",undefined,draft,preview,target),201);
      expect(Object.keys(receipt).sort()).toEqual(["annotationIds","createdAt","id","projectId","round","title"]);
      expect(receipt.annotationIds).toEqual(draft.annotations.map(a=>a.id));expect(receipt.round).toBe(1);
      expect(await body(request("/submit",undefined,draft,preview,target),201)).toEqual(receipt);
      const saved=await rounds.list(who);expect(saved).toHaveLength(1);expect(saved[0].author.role).toBe("author");
      expect(saved[0].author.name).toBe("Preview reviewer");expect(saved[0].status).toBe("submitted");expect(saved[0].approvedAt).toBeNull();
      await body(request("/submit",undefined,{...draft,title:"Changed"},preview,target),409);
      await body(request("/submit",undefined,{...draft,role:"reviewer"},preview,target),400);
      await body(request("/submit",undefined,{...draft,id:randomUUID(),projectId:randomUUID()},preview,target),400);
      const wrong=structuredClone(draft);wrong.id=randomUUID();wrong.annotations[0].capture.url="https://unrelated.example/page";
      await body(request("/submit",undefined,wrong,preview,target),400);
      await body(request("/submit",undefined,{...draft,id:randomUUID()},"https://unrelated.example",target),403);
      await body(request("/submit",undefined,draft,"",target),403);
      for(const path of ["/config","/projects","/rounds","/batches",`/batches/${draft.id}`,`/batches/${draft.id}/json`])
        await body(request(path,reviewer,undefined,preview,target),404);
      for(const path of ["/auth/protected","/auth/local","/connect",`/batches/${draft.id}/approve`,`/batches/${draft.id}/delete`,`/batches/${draft.id}/restore`,`/batches/${draft.id}/start`])
        await body(request(path,reviewer,{},preview,target),404);
      await rounds.remove(draft.id,who);await body(request("/submit",undefined,draft,preview,target),404);
      expect(await rounds.list(who)).toEqual([]);
    }finally{await rm(dir,{recursive:true,force:true});}
  });
  test("bounds submission bursts and fails closed when hosted storage is missing", async () => {
    const dir=await mkdtemp(join(tmpdir(),"qa-anon-rate-"));
    try{
      const rounds=new JsonRounds(localFiles(dir));const who={id:"r",name:"Reviewer",email:"",role:"reviewer" as const};
      const project=await rounds.createProject({name:"Rate test",previewUrl:preview},who);
      const target=createApp({env:{...env,QA_MODE:"submit",QA_PROJECTS_JSON:undefined},store:rounds,now:()=>clock});
      const draft={...input(),projectId:project.id};delete draft.annotations[0].capture.revision;
      for(let i=0;i<20;i++)await body(request("/submit",undefined,draft,preview,target),201);
      await body(request("/submit",undefined,draft,preview,target),429);expect(await rounds.list(who)).toHaveLength(1);
      clock+=60001;await body(request("/submit",undefined,draft,preview,target),201);
      const broken=createApp({env:{NODE_ENV:"production",QA_MODE:"submit",APP_URL:"https://submit.example.com"},store:rounds});
      await body(request("/submit",undefined,draft,preview,broken),503);
    }finally{await rm(dir,{recursive:true,force:true});}
  });
});

describe("Authenticated submission service", () => {
  test("accepts only a verified connection for the project and returns a repeatable receipt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-connected-"));
    try {
      const rounds = new JsonRounds(localFiles(dir));
      const host = "https://qa.example.com";
      const receiverUrl = "https://submit.example.com";
      const hosted = { ...env, NODE_ENV: "production", VERCEL: "1", BLOB_READ_WRITE_TOKEN: "fixture-private-store",
        QA_SUBMIT_SESSION_SECRET: "test-receiver-secret-with-at-least-32-characters" };
      const user = { id: "google:fixture", name: "Review author", email: "author@example.com", role: "author" as const };
      const studioEnv = {
        ...hosted,
        APP_URL: host,
        QA_GOOGLE_CLIENT_ID: "fixture-google-client",
        QA_GOOGLE_DOMAIN: "example.com",
        QA_REVIEWERS: "reviewer@example.com",
        QA_AUTHENTICATED_SUBMIT_URL: receiverUrl,
      };
      const studio = createApp({ env: studioEnv, store: rounds, verifyGoogle: async () => user });
      const receiverEnv = { ...hosted, APP_URL: receiverUrl, QA_MODE: "authenticated-submit" };
      const receiver = createApp({ env: receiverEnv, store: rounds });
      const config = await body(request("/config", undefined, undefined, host, studio));
      expect(config).toMatchObject({ authMode: "google", authenticatedSubmitUrl: receiverUrl });

      const session = await body<{ token: string }>(request("/auth/google", undefined, { credential: "fixture" }, host, studio));
      const scope = { projectId: defaultProject.id, origin: preview };
      const grant = await body<{ token: string }>(request("/connect", session.token, { ...scope, inline: true }, host, studio));
      const { token } = grant;
      await body(request("/me", token, undefined, host, studio), 401);
      const preflight = await receiver.request(receiverUrl + "/api/submit", {
        method: "OPTIONS",
        headers: { Origin: preview, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(preview);
      expect(preflight.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, Content-Type");
      expect(preflight.headers.get("Access-Control-Allow-Credentials")).toBeNull();
      expect(await body(request("/me", token, undefined, preview, receiver))).toEqual({ ...user, scope });

      const draft = input();
      await body(request("/submit", undefined, draft, preview, receiver), 401);
      await body(request("/submit", token + "x", draft, preview, receiver), 401);
      await body(request("/submit", session.token, draft, preview, receiver), 401);
      await body(request("/submit", token, draft, "", receiver), 403);
      await body(request("/submit", token, draft, "https://preview.example.com", receiver), 403);
      await body(request("/submit", token, { ...draft, projectId: other.id }, preview, receiver), 403);
      await body(request("/submit", token, { ...draft, author: { email: "other@example.com" } }, preview, receiver), 400);

      const receipt = await body<Record<string, unknown>>(request("/submit", token, draft, preview, receiver), 201);
      expect(Object.keys(receipt).sort()).toEqual(["annotationIds", "createdAt", "id", "projectId", "round", "title"]);
      expect(receipt.annotationIds).toEqual(draft.annotations.map(a => a.id));
      expect(await body(request("/submit", token, draft, preview, receiver), 201)).toEqual(receipt);
      const saved = await rounds.list(user);
      expect(saved).toHaveLength(1);
      expect(saved[0].author).toEqual({ ...user, scope });
      await body(request("/rounds", token, undefined, preview, receiver), 404);
      await body(request(`/batches/${draft.id}/approve`, token, {}, preview, receiver), 404);

      const local = await body<{ token: string }>(request("/connect", reviewer, scope, origin, app));
      await body(request("/submit", local.token, draft, preview, receiver), 401);
      const shared = createApp({ env: { ...studioEnv, QA_AUTH_MODE: "vercel" }, store: rounds });
      const sharedSession = await body<{ token: string }>(request("/auth/protected", undefined, {}, host, shared));
      await body(request("/connect", sharedSession.token, { ...scope, inline: true }, host, shared), 403);
      await body(request("/submit", sharedSession.token, draft, preview, receiver), 401);

      const broken = createApp({ env: { ...receiverEnv, QA_SUBMIT_SESSION_SECRET: undefined }, store: rounds });
      await body(request("/submit", token, draft, preview, broken), 503);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Signed private submissions", () => {
  test("closes the connection, recovers the exact upload after expiry, and attributes one inbox round", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-signed-"));
    try {
      const target = createApp({ env: { ...env, QA_DATA_DIR: dir }, now: () => clock });
      const scope = { projectId: defaultProject.id, origin: preview, storage: true };
      const connect = (token: string, extra = {}) => request("/connect", token, { ...scope, ...extra }, origin, target);
      expect((await (await request("/config", undefined, undefined, origin, target)).json()).storageSubmissions).toBe(true);
      await body(request("/connect", undefined, scope, origin, target), 401);
      await body(request("/connect", author, scope, preview, target), 403);
      const { slots, user, project } = await body<StorageConnection>(connect(author));
      expect(project).toEqual(await body(request(`/preview?project=${defaultProject.id}&origin=${encodeURIComponent(preview)}`, undefined, undefined, preview, target)));
      expect(project).toMatchObject({ repo: "", previewUrl: preview + "/", origins: [preview] });
      expect(slots).toHaveLength(3);
      expect(new Set(slots.map(s => s.id)).size).toBe(3);
      expect(user).toMatchObject({ email: "author@local.test", role: "author", scope: { projectId: defaultProject.id, origin: preview } });
      const [slot, bad] = slots, draft = { ...input(), id: slot.id }, text = JSON.stringify(draft);
      const headers = { Origin: preview, "Content-Type": "application/json" };
      const put = (url: string, text: string) => target.request(url, { method: "PUT", headers, body: text });
      await body(put(slot.putUrl.replace(slot.id, bad.id), text), 403);
      await body(put(slot.getUrl, text), 403);
      await body(request("/batches", reviewer, draft, origin, target), 409);
      await body(put(bad.putUrl, JSON.stringify({ ...draft, id: bad.id, author: { email: "fake@local.test" } })), 201);
      await body(put(slot.putUrl, text), 201);
      await body(put(slot.putUrl, JSON.stringify({ ...draft, title: "Replacement" })), 409);
      clock += 3_600_001;
      await body(put(slot.putUrl, text), 403);
      await body(connect(reviewer, { resume: slot.id }), 403);
      await body(connect(author, { resume: slot.id, projectId: other.id }), 403);
      await body(connect(author, { resume: slot.id, origin: defaultProject.origins[1] }), 403);
      await body(connect(author, { resume: randomUUID() }), 403);
      const next = await body<StorageConnection>(connect(author, { resume: slot.id }));
      expect(next.slots).toHaveLength(1);
      expect(await (await target.request(next.slots[0].getUrl, { headers })).text()).toBe(text);
      const restarted = createApp({ env: { ...env, QA_DATA_DIR: dir }, now: () => clock });
      const detail = await body<Batch>(request("/batches/" + slot.id, reviewer, undefined, origin, restarted));
      expect(detail).toMatchObject({ id: slot.id, round: 1, author: user, annotations: draft.annotations });
      expect(detail.events[0].actor).toBe("author@local.test");
      const lists = await Promise.all(["/rounds", "/batches", "/rounds"].map(path => body<Batch[]>(request(path, reviewer, undefined, origin, restarted))));
      expect(lists.map(list => list.map(b => b.id))).toEqual([[slot.id], [slot.id], [slot.id]]);
      await body(request("/batches/" + bad.id, reviewer, undefined, origin, restarted), 404);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  test("isolates invalid uploads and handles simultaneous inbox reads without reimporting settled payloads", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-ingest-"));
    try {
      const files = localFiles(dir), rounds = new JsonRounds(files);
      const target = createApp({ env, store: rounds });
      const scope = { projectId: defaultProject.id, origin: preview, storage: true };
      const connect = () => body<StorageConnection>(request("/connect", reviewer, scope, origin, target));
      const slots = [...(await connect()).slots, ...(await connect()).slots];
      const drafts = slots.map(s => ({ ...input(), id: s.id }));
      drafts[0].annotations[0].capture.url = defaultProject.origins[1] + "/example/";
      drafts[1].annotations[0].capture.revision = "0".repeat(40);
      drafts[2].annotations[0].capture.breakpoint = defaultProject.breakpoints[2];
      drafts[3].projectId = other.id;
      for (let i = 0; i < slots.length; i++) {
        await body(target.request(slots[i].putUrl, { method: "PUT", headers: { Origin: preview, "Content-Type": "application/json" }, body: JSON.stringify(drafts[i]) }), 201);
      }
      const list = () => body<Batch[]>(request("/batches", reviewer, undefined, origin, target));
      const both = await Promise.all([list(), list()]);
      for (const batches of both) {
        expect(batches.map(b => b.id).sort()).toEqual(drafts.slice(4).map(d => d.id).sort());
        expect(batches.map(b => b.round).sort()).toEqual([1, 2]);
      }
      const reads = vi.spyOn(files, "read");
      await list();
      expect(reads.mock.calls.filter(([key]) => key.startsWith("submitted/"))).toEqual([]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  test("signs one private object for JSON writes and exact reads without exposing the signing key", async () => {
    const clientSigningToken = Buffer.alloc(32, 7).toString("base64url");
    const validUntil = Date.now() + 3_600_000, pathname = "submitted/project/example.json";
    const issue = vi.mocked((await import("@vercel/blob")).issueSignedToken);
    issue.mockImplementationOnce(async opts => ({
      delegationToken: Buffer.from(JSON.stringify({ storeId: "store_test", ...opts, token: undefined })).toString("base64url") + ".fixture",
      clientSigningToken, validUntil,
    }));
    try {
      const urls = await (await blobFiles("test-store-key")).sign!(pathname, validUntil);
      expect(issue).toHaveBeenCalledWith({ token: "test-store-key", pathname, validUntil, operations: ["put", "get"], allowedContentTypes: ["application/json"], maximumSizeInBytes: 4_200_000 });
      expect(Object.keys(urls).sort()).toEqual(["getUrl", "putUrl"]);
      expect(JSON.stringify(urls)).not.toContain(clientSigningToken);
      expect(JSON.stringify(urls)).not.toContain("test-store-key");
      const put = new URL(urls.putUrl), get = new URL(urls.getUrl);
      expect(put.searchParams.get("pathname")).toBe(pathname);
      expect(put.search).toMatch(/allow-overwrite=false/);
      expect(put.search).toMatch(/add-random-suffix=false/);
      expect(get.hostname).toMatch(/\.private\.blob\.vercel-storage\.com$/);
      expect(get.pathname).toBe("/" + pathname);
      expect(get.searchParams.get("cache")).toBe("0");
    } finally { issue.mockClear(); }
  });
});

describe("Central JSON projects and rounds", () => {
  test("the desk reuses immutable summaries and reads live access and review state", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-desk-"));
    try {
      const files = localFiles(dir);
      const read = vi.fn(files.read);
      const rounds = new JsonRounds({ ...files, read });
      const google = { id: "google:1", email: "person@example.test", name: "Person", role: "author" as const };
      const vercel = { ...google, id: "vercel:1" };
      const manager = { ...vercel, role: "reviewer" as const };
      const first = await rounds.submit(input(), defaultProject, google);
      const mixed = input();
      mixed.annotations.push({...annotation(), capture: {...annotation().capture, url: defaultProject.origins[1]}});
      const second = await rounds.submit(mixed, defaultProject, vercel);
      const scoped = { ...vercel, scope: { projectId: defaultProject.id, origin: preview } };
      async function parity(who: typeof manager | typeof google | typeof scoped) {
        const expected = (await rounds.list(who)).map(summarize);
        expect(await rounds.summaries(who)).toEqual(expected);
      }
      const readOnlyCache = new JsonRounds({ ...files, write: async (key, text, etag) => {
        if (key.startsWith("desk/")) throw new Error("Index writes unavailable");
        return files.write(key, text, etag);
      }});
      expect(await readOnlyCache.summaries(manager)).toEqual((await rounds.list(manager)).map(summarize));
      await Promise.all([parity(manager), parity(manager)]);
      read.mockClear();
      const warm = await rounds.summaries(manager);
      expect(warm).toHaveLength(2);
      expect(read.mock.calls.some(([key]) => key.startsWith("rounds/"))).toBe(false);
      expect(warm.some(row => "annotations" in row)).toBe(false);
      expect(await rounds.summaries(vercel)).toHaveLength(1);
      expect(await rounds.summaries(scoped)).toEqual([]);
      await rounds.approve(first.id, manager, first.version, first.hash);
      await rounds.setLinearIssue(first.id, "https://linear.app/example/issue/EX-111/test", manager);
      await rounds.remove(second.id, manager);
      await parity(manager);
      await parity(vercel);
      await rounds.restore(second.id, manager);
      await rounds.submit(input(), defaultProject, vercel);
      await parity(google);
      await parity(scoped);
      await parity(manager);
    } finally {
      await rm(dir, {recursive:true, force:true});
    }
  });
  test("checks unique PR links in the background, archives confirmed merges, and keeps saved links and restores", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-github-"));
    try {
      const jsonStore = new JsonRounds(localFiles(dir));
      const createTarget = () => createApp({
        env: { ...env, QA_PROJECTS_JSON: undefined, QA_GITHUB_REPOS: "Example/Website", QA_GITHUB_TOKEN: "test-github-token", CRON_SECRET: workerToken + "-cron" },
        store: jsonStore,
        now: () => clock,
      });
      let target = createTarget();
      let mergedAt: string | null = null;
      let detailIssue = "";
      const pr = (number: number, issue: string, repo = "example/website") => ({
        number, body: `See [Linear issue](${issue}).`,
        pull_request: { html_url: `https://github.com/${repo}/pull/${number}` },
      });
      const issue = "https://linear.app/example/issue/GROW-182/identity-stats";
      const ambiguous = "https://linear.app/example/issue/GROW-181/quote-and-badges";
      const github = vi.fn(async (url: URL) => {
        if (url.pathname === "/repos/example/website/pulls/1540") {
          return Response.json({
            number: 1540, html_url: "https://github.com/example/website/pull/1540",
            merged: Boolean(mergedAt), merged_at: mergedAt, body: detailIssue || issue,
          });
        }
        const items = url.searchParams.get("q")?.includes("GROW-182")
          ? [pr(1540, "https://linear.app/example/issue/grow-182/renamed"),
            pr(1541, "https://linear.app/other/issue/GROW-182"),
            pr(1542, "https://linear.app/example/issue/GROW-1820"),
            pr(1543, issue, "other/website")]
          : [pr(1536, ambiguous), pr(1537, ambiguous)];
        return Response.json({ total_count: items.length, incomplete_results: false, items });
      });
      vi.stubGlobal("fetch", github);
      const project = await body<Project>(request("/projects", reviewer, {
        name: "Website", previewUrl: preview, repoName: "website", linearIssue: issue,
      }, origin, target), 201);
      const outside = await body<Project>(request("/projects", reviewer, {
        name: "Other website", previewUrl: preview, repoName: "other/website", linearIssue: issue,
      }, origin, target), 201);
      const submit = (projectId: string) => body<Batch>(request("/batches", author, {
        ...input(), projectId,
      }, origin, target), 201);
      const first = await submit(project.id);
      const second = await submit(project.id);
      const third = await submit(project.id);
      const fourth = await submit(outside.id);
      await body(request(`/batches/${third.id}/linear-issue`, reviewer, { url: ambiguous }, origin, target));
      const summaries = () => body<Round[]>(request("/rounds", reviewer, undefined, origin, target));
      const expected = { number: 1540, url: "https://github.com/example/website/pull/1540" };
      const sync = () => request("/cron/archive-rounds", workerToken + "-cron", undefined, origin, target);
      expect((await summaries()).every(row => !row.pullRequest)).toBe(true);
      await body(request("/cron/archive-rounds", reviewer, undefined, origin, target), 401);
      await body(request("/cron/archive-rounds", workerToken, undefined, origin, target), 401);
      expect(github).not.toHaveBeenCalled();
      await body(sync());
      for (const round of await summaries()) {
        expect(round.pullRequest).toEqual([first.id, second.id].includes(round.id) ? expected : undefined);
      }
      const queries = github.mock.calls.filter(([url]) => url.pathname === "/search/issues").map(([url]) => `${url.origin}${url.pathname}?${url.searchParams.get("q")}`);
      expect(queries.sort()).toEqual([
        'https://api.github.com/search/issues?repo:example/website is:pr in:body "GROW-181"',
        'https://api.github.com/search/issues?repo:example/website is:pr in:body "GROW-182"',
      ]);
      await summaries();
      const own = await body<Round[]>(request("/rounds", author, undefined, origin, target));
      expect(own.some((round) => round.id === first.id)).toBe(true);
      expect(own.every((round) => !round.pullRequest)).toBe(true);
      const grant = await body<{ token: string }>(request("/connect", author, { projectId: project.id, origin: preview }, origin, target));
      const scoped = await body<Round[]>(request("/rounds", grant.token, undefined, preview, target));
      expect(scoped.map(({ id }) => id).sort()).toEqual([first.id, second.id, third.id].sort());
      expect(scoped.every((round) => !round.pullRequest)).toBe(true);
      expect(github).toHaveBeenCalledTimes(3);
      expect(await body<Batch>(request(`/batches/${first.id}`, reviewer, undefined, origin, target))).not.toHaveProperty("pullRequest");
      clock += 61_000;
      mergedAt = new Date(clock).toISOString();
      detailIssue = ambiguous;
      await body(sync());
      expect(await summaries()).toHaveLength(4);
      detailIssue = issue;
      const archived = await body<{ archived: number }>(sync());
      expect(archived.archived).toBe(2);
      target = createTarget();
      const counted = github.mock.calls.length;
      expect((await summaries()).map(row => row.id).sort()).toEqual([third.id, fourth.id].sort());
      expect((await body<Batch[]>(request("/batches", author, undefined, origin, target))).map(row => row.id).sort())
        .toEqual([third.id, fourth.id].sort());
      for (const [token, from] of [[reviewer, origin], [author, origin], [grant.token, preview]]) {
        const saved = await body<Batch>(request("/batches/" + first.id, token, undefined, from, target));
        expect(saved.archivedAt).toBe(mergedAt);
        expect(saved.annotations).toEqual(first.annotations);
        expect(saved.author).toEqual(first.author);
      }
      expect(github).toHaveBeenCalledTimes(counted);
      const restore = (token: string, from = origin) => request("/batches/" + first.id + "/unarchive", token, {}, from, target);
      await body(restore(author), 403);
      await body(restore(grant.token, preview), 403);
      expect(await body<Batch>(restore(reviewer))).not.toHaveProperty("archivedAt");
      clock += 1000;
      const newer = await submit(project.id);
      expect(await body(sync())).toMatchObject({ archived: 0 });
      expect((await summaries()).map(row => row.id).sort()).toEqual([first.id, third.id, fourth.id, newer.id].sort());
      github.mockRejectedValue(new Error("GitHub is unavailable"));
      await body(sync(), 503);
      const fallback = await summaries();
      expect(fallback.map(({ id }) => id).sort()).toEqual([first.id, third.id, fourth.id, newer.id].sort());
      expect(fallback.find(row => row.id === first.id)?.pullRequest).toEqual(expected);
      await body(request(`/batches/${second.id}/linear-issue`, reviewer, {url: ambiguous}, origin, target));
      expect((await summaries()).some(row => row.id === second.id && !row.pullRequest && !row.archivedAt)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("archives projects without changing round evidence or access", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-project-archive-"));
    try {
      const files = localFiles(dir);
      const store = new JsonRounds(files);
      let time = clock;
      const target = createApp({ env, store, now: () => time });
      const project = await body<Project>(request("/projects", reviewer, { name: "Archive test", previewUrl: preview }, origin, target), 201);
      const draft = { ...input(), projectId: project.id };
      delete draft.annotations[0].capture.revision;
      const round = await body<Batch>(request("/batches", author, draft, origin, target), 201);
      const saved = await files.read(`rounds/${round.id}.json`);
      const savedProject = await files.read(`projects/${project.id}.json`);
      const grant = await body<{ token: string }>(request("/connect", reviewer, { projectId: project.id, origin: preview }, origin, target));
      const archivePath = `/projects/${project.id}/archive`;
      await body(request(archivePath, author, { archived: true }, origin, target), 403);
      await body(request(archivePath, grant.token, { archived: true }, origin, target), 403);
      await body(request(archivePath, reviewer, { archived: true }, preview, target), 403);

      const archived = await body<Project>(request(archivePath, reviewer, { archived: true }, origin, target));
      expect(archived).toEqual({ ...project, archivedAt: new Date(time).toISOString() });
      time += 1000;
      expect(await body<Project>(request(archivePath, reviewer, { archived: true }, origin, target))).toEqual(archived);
      const config = await body<{ projects: Project[] }>(request("/config", reviewer, undefined, origin, target));
      expect(config.projects).toContainEqual(archived);
      expect(config.projects).toContainEqual(other);
      expect(await body<Batch>(request(`/batches/${round.id}`, author, undefined, origin, target))).toEqual(round);
      expect(await body<Round[]>(request("/rounds", reviewer, undefined, origin, target))).toEqual([summarize(round)]);
      expect(await files.read(`rounds/${round.id}.json`)).toEqual(saved);
      expect(await files.read(`projects/${project.id}.json`)).toEqual(savedProject);
      expect(await body<Project>(request(`/projects/${project.id}`, reviewer, {
        name: project.name, previewUrl: project.previewUrl, origins: [...project.origins, ...project.origins],
      }, origin, target))).toEqual(project);
      expect(await store.withProjectArchives([project])).toEqual([archived]);

      expect(await body<Project>(request(archivePath, reviewer, { archived: false }, origin, target))).toEqual(project);
      const reopened = new JsonRounds(localFiles(dir));
      expect(await reopened.projects()).toContainEqual(project);

      const seedPath = `/projects/${defaultProject.id}/archive`;
      const seed = await body<Project>(request(seedPath, reviewer, { archived: true }, origin, target));
      expect(seed).toEqual({ ...defaultProject, archivedAt: new Date(time).toISOString() });
      expect(await files.read(`projects/${defaultProject.id}.json`)).toBeNull();
      const revisedSeed = { ...defaultProject, origins: [preview] };
      const effectiveProjects = await reopened.withProjectArchives(await reopened.projects([revisedSeed]));
      expect(effectiveProjects).toContainEqual({ ...revisedSeed, archivedAt: seed.archivedAt });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("keeps deleted rounds out of lists and old links without reusing their numbers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-delete-"));
    try {
      const files = localFiles(dir), jsonStore = new JsonRounds(files);
      const target = createApp({ env: { ...env, QA_PROJECTS_JSON: undefined }, store: jsonStore });
      const project = await body<Project>(request("/projects", reviewer, { name: "Delete test", previewUrl: preview }, origin, target), 201);
      const draft = { ...input(), projectId: project.id };
      delete draft.annotations[0].capture.revision;
      const first = await body<Batch>(request("/batches", author, draft, origin, target), 201);
      const evidence = await files.read(`rounds/${first.id}.json`);
      const grant = await body<{token: string}>(request("/connect", reviewer, {projectId: project.id, origin: preview}, origin, target));
      await body(request(`/batches/${first.id}/delete`, author, {}, origin, target), 403);
      await body(request(`/batches/${first.id}/delete`, grant.token, {}, preview, target), 403);
      await body(request(`/batches/${first.id}/delete`, reviewer, {}, "https://unrelated.example", target), 403);
      const removed = await body<Batch>(request(`/batches/${first.id}/delete`, reviewer, {}, origin, target));
      expect(removed.deletedAt).toBeTruthy();
      expect(await body(request("/rounds", reviewer, undefined, origin, target))).toEqual([]);
      expect(await body(request("/batches", reviewer, undefined, origin, target))).toEqual([]);
      await body(request(`/batches/${first.id}`, author, undefined, origin, target), 404);
      await body(request(`/batches/${first.id}`, reviewer, undefined, origin, target), 404);
      expect(await body(request("/rounds?includeDeleted=1", reviewer, undefined, origin, target))).toEqual([]);
      await body(request(`/batches/${first.id}/approve`, reviewer, { version: first.version, hash: first.hash }, origin, target), 404);
      await body(request(`/batches/${first.id}/json`, reviewer, undefined, origin, target), 404);
      await body(request(`/batches/${first.id}/handoff`, reviewer, undefined, origin, target), 404);
      const again = await body<Batch>(request(`/batches/${first.id}/delete`, reviewer, {}, origin, target));
      expect(again.deletedAt).toBe(removed.deletedAt);
      await body(request("/batches", author, draft, origin, target), 404);
      const reopened = new JsonRounds(localFiles(dir));
      const who = {id: "local:reviewer", name: "Reviewer", email: "reviewer@local.test", role: "reviewer" as const};
      expect(await reopened.list(who)).toEqual([]);
      expect((await reopened.list(who, undefined, undefined, true))).toHaveLength(1);
      const second = { ...input(), projectId: project.id };
      delete second.annotations[0].capture.revision;
      const saved = await body<Batch>(request("/batches", author, second, origin, target), 201);
      expect(saved.round).toBe(2);
      const own = { ...input(), projectId: project.id };
      delete own.annotations[0].capture.revision;
      const reviewRound = await body<Batch>(request("/batches", reviewer, own, origin, target), 201);
      await body(request(`/batches/${reviewRound.id}/delete`, reviewer, {}, origin, target));
      await body(request("/batches", reviewer, own, origin, target), 410);
      await body(request(`/batches/${first.id}/restore`, reviewer, {}, origin, target), 404);
      expect(await files.read(`rounds/${first.id}.json`)).toEqual(evidence);
      expect(await body<Batch[]>(request("/rounds", reviewer, undefined, origin, target))).toHaveLength(1);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  test("creates projects without Git setup and persists immutable approved rounds", async () => {
    const issue = "https://linear.app/example/issue/GROW-89/competitors";
    const otherIssue = "https://linear.app/example/issue/GROW-123/follow-up";
    const dir = await mkdtemp(join(tmpdir(), "qa-central-"));
    try {
      const files = localFiles(dir),
        jsonStore = new JsonRounds(files);
      const target = createApp({
        env: { ...env, QA_PROJECTS_JSON: undefined },
        store: jsonStore,
      });
      await body(
        request(
          "/projects",
          author,
          { name: "Website", previewUrl: preview },
          origin,
          target,
        ),
        403,
      );
      const project = await body<Project>(
        request(
          "/projects",
          reviewer,
          { name: "Website", previewUrl: preview, repoName: "  demo-site  ", linearIssue: issue },
          origin,
          target,
        ),
        201,
      );
      expect(project.repo).toBe("");
      expect(project.repoName).toBe("demo-site");
      expect(project.linearIssue).toBe(issue);
      const publicConfig = await body<{projects: Project[]}>(request("/config",undefined,undefined,origin,target));
      expect(publicConfig.projects).toEqual([]);
      const privateConfig = await body<{projects: Project[]}>(request("/config",reviewer,undefined,origin,target));
      expect(privateConfig.projects.some(p=>p.id === project.id)).toBe(true);
      const settings = await body<Project>(request(`/preview?project=${project.id}&origin=${encodeURIComponent(preview)}`,undefined,undefined,preview,target));
      expect(settings.previewUrl).toBe(preview+"/");expect(settings.origins).toEqual([preview]);expect(settings.repo).toBe("");
      expect(settings.repoName).toBeUndefined();

      await body(request(`/projects/${project.id}`,author,{name:"Website",previewUrl:preview},origin,target),403);
      const updatedProject = await body<Project>(request(`/projects/${project.id}`,reviewer,{name:"Website",previewUrl:preview,origins:["https://next-preview.example.com"]},origin,target));
      expect(updatedProject.origins).toContain("https://next-preview.example.com");
      expect(updatedProject.repoName).toBe("demo-site");

      const grant = await body<{token:string}>(request("/connect",author,{projectId:project.id,origin:preview},origin,target));
      const scoped = await body<{scope:{projectId:string}}>(request("/me",grant.token,undefined,preview,target));
      expect(scoped.scope.projectId).toBe(project.id);
      const scopedConfig = await body<{projects: Project[]}>(request("/config", grant.token, undefined, preview, target));
      expect(scopedConfig.projects[0].id).toBe(project.id);
      expect(scopedConfig.projects[0].repoName).toBeUndefined();
      expect(scopedConfig.projects[0].linearIssue).toBeUndefined();

      const draft = { ...input(), projectId: project.id };
      delete draft.annotations[0].capture.revision;
      const first = await body<Batch>(
        request("/batches", author, draft, origin, target),
        201,
      );
      expect(first.round).toBe(1);
      expect(first.project.repoName).toBeUndefined();
      expect(first.project.linearIssue).toBeUndefined();
      expect(first.linearIssue).toBe(issue);
      const issueEndpoint = `/batches/${first.id}/linear-issue`;
      await body(request(issueEndpoint, author, { url: otherIssue }, origin, target), 403);
      await body(request(issueEndpoint, reviewer, { url: "https://linear.app.example.com/example/issue/GROW-89" }, origin, target), 400);
      const override = await body<Batch>(request(issueEndpoint, reviewer, { url: otherIssue }, origin, target));
      expect(override.linearIssue).toBe(otherIssue);
      expect(override.hash).toBe(first.hash);
      const before = await files.read(`rounds/${first.id}.json`);
      await body(
        request(
          `/batches/${first.id}/json`,
          reviewer,
          undefined,
          origin,
          target,
        ),
        409,
      );
      await body(
        request(
          `/batches/${first.id}/approve`,
          author,
          { version: first.version, hash: first.hash },
          origin,
          target,
        ),
        403,
      );
      await body(
        request(
          `/batches/${first.id}/approve`,
          reviewer,
          { version: first.version, hash: "0".repeat(64) },
          origin,
          target,
        ),
        409,
      );
      await body(
        request(
          `/batches/${first.id}/approve`,
          reviewer,
          { version: first.version, hash: first.hash },
          origin,
          target,
        ),
      );
      const exported = await body<{ batch: BatchInput & { linearIssue?: string } }>(
        request(
          `/batches/${first.id}/json`,
          reviewer,
          undefined,
          origin,
          target,
        ),
      );
      expect(exported.batch.annotations).toEqual(draft.annotations);
      expect(exported.batch.linearIssue).toBe(otherIssue);
      expect(await files.read(`rounds/${first.id}.json`)).toEqual(before);
      const replay = await body<Batch>(
        request("/batches", author, draft, origin, target),
        201,
      );
      expect(replay.id).toBe(first.id);
      expect(replay.round).toBe(1);
      expect(replay.status).toBe("approved");
      const moved = await body<Project>(request(`/projects/${project.id}`, reviewer, {
        name: project.name, previewUrl: project.previewUrl, origins: updatedProject.origins, repoName: "another-site",
      }, origin, target));
      expect(moved.id).toBe(project.id);
      const reopened = new JsonRounds(localFiles(dir));
      expect(await reopened.projects()).toEqual([moved]);
      expect(moved.repoName).toBe("another-site");
      const rounds = await reopened.list({
        id: "local:reviewer",
        name: "Reviewer",
        email: "reviewer@local.test",
        role: "reviewer",
      });
      expect(rounds).toHaveLength(1);
      expect(rounds[0].approvedAt).toBeTruthy();
      const summaries = await body<
        Array<{ comments: number; annotations?: unknown; linearIssue?: string }>
      >(request("/rounds", reviewer, undefined, origin, target));
      expect(summaries[0].comments).toBe(1);
      expect(summaries[0].linearIssue).toBe(otherIssue);
      const inherited = await body<Batch>(request(issueEndpoint, reviewer, { url: "" }, origin, target));
      expect(inherited.linearIssue).toBe(issue);
      expect(inherited.linearIssueOverride).toBeUndefined();
      expect(inherited.approvedAt).toBeTruthy();
      expect(summaries[0].annotations).toBeUndefined();
      await body(
        request(
          `/batches/${first.id}/start`,
          reviewer,
          { version: first.version, hash: first.hash },
          origin,
          target,
        ),
        503,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test("keeps concurrent submissions distinct and retries idempotent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qa-concurrent-"));
    try {
      const jsonStore = new JsonRounds(localFiles(dir));
      const who = {
        id: "reviewer",
        name: "Reviewer",
        email: "reviewer@local.test",
        role: "reviewer" as const,
      };
      const project = await jsonStore.createProject(
        { name: "Website", previewUrl: preview },
        who,
      );
      const drafts = Array.from({ length: 8 }, () => ({
        ...input(),
        projectId: project.id,
      }));
      const saved = await Promise.all(
        drafts.map((d) => jsonStore.submit(d, project, who)),
      );
      expect(new Set(saved.map((b) => b.round)).size).toBe(8);
      await Promise.all(drafts.map((d) => jsonStore.submit(d, project, who)));
      expect(await jsonStore.list(who)).toHaveLength(8);
      const altered = { ...drafts[0], title: "Changed after submission" };
      await expect(
        jsonStore.submit(altered, project, who),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("widget submission readback", () => {
  test("checks the exact stored feedback after a lost response and detects a slot used by another tab", async () => {
    const { submitStored } = await import("../src/shared/api");
    const draft = input();
    const slot = { id: draft.id, expiresAt: Date.now() + 60_000, putUrl: "https://upload.test/slot", getUrl: "https://read.test/slot" };
    const changed = structuredClone(draft);
    changed.annotations[0].comment += " From a different tab.";
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError("Response lost"))
      .mockResolvedValueOnce(new Response(JSON.stringify(draft)))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(changed)))
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    try {
      await expect(submitStored(slot, draft)).resolves.toMatchObject({ id: draft.id, annotationIds: [draft.annotations[0].id] });
      await expect(submitStored(slot, draft)).rejects.toMatchObject({ status: 409 });
      await expect(submitStored(slot, draft)).rejects.toThrow("Retry from the widget");
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([slot.putUrl, slot.getUrl, slot.putUrl, slot.getUrl, slot.putUrl, slot.getUrl]);
    } finally { vi.unstubAllGlobals(); }
  });
});
