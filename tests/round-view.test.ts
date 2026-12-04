import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ sessionUser: vi.fn(), hasSession: vi.fn() }));
vi.mock("@/server/auth", async (original) => ({
  ...(await original<typeof import("@/server/auth")>()),
  sessionUser: mocks.sessionUser,
  hasSession: mocks.hasSession,
}));

import { issueImagePass } from "@/server/auth";
import { GET as dashboardImage } from "@/app/dashboard/image/[round]/[comment]/route";
import { GET as completeLaunch, POST as startLaunch } from "@/app/dashboard/open-with-notes/[round]/route";
import { GET as read, POST as exchange } from "@/app/api/round-view/[round]/route";
import { receiveRound } from "@/server/round-intake";
import { database } from "@/server/database";
import { pngImage, preview, widgetExport } from "./support/export";
import { startTestDatabase } from "./support/postgres";

const studio = "https://qa.example";
const reviewer = { name: "Sam", email: "sam@example.com", expires: Math.floor(Date.now() / 1000) + 3600 };
const project = "mangomint/mt-www";
const context = (round: string) => ({ params: Promise.resolve({ round }) });
const pulls = { forBranch: async () => null, forCommit: async () => null, details: async () => null };
const launchUrl = (round: string) => `${studio}/dashboard/open-with-notes/${round}`;
const startRequest = (round: string, origin = studio) =>
  new NextRequest(launchUrl(round), { method: "POST", headers: { Origin: origin } });
const finishRequest = (round: string, challenge: string, launch: string, cookie: string, origin = preview) =>
  new NextRequest(`${launchUrl(round)}?${new URLSearchParams({ challenge, "qa-round-launch": launch })}`, {
    headers: { Referer: origin, Cookie: cookie },
  });
const exchangeRequest = (round: string, code: string, verifier: string, origin = preview) =>
  new Request(`${studio}/api/round-view/${round}`, {
    method: "POST", headers: { Origin: origin }, body: JSON.stringify({ code, verifier }),
  });
const readRequest = (round: string, token = "", query = "", origin = preview) =>
  new Request(`${studio}/api/round-view/${round}${query}`, { headers: { Authorization: `Bearer ${token}`, Origin: origin } });

let stop: () => Promise<void>;
beforeAll(async () => {
  vi.stubEnv("QA_GOOGLE_CLIENT_ID", "test-client");
  vi.stubEnv("QA_GOOGLE_DOMAIN", "example.com");
  vi.stubEnv("QA_SESSION_SECRET", "0123456789abcdef0123456789abcdef");
  stop = await startTestDatabase();
});
afterAll(async () => {
  await stop();
  vi.unstubAllEnvs();
});

it("opens one submitted round after sign-in and serves drawings and screenshots on demand", async () => {
  const feedback = widgetExport({ comments: ["First note", "Other page"], screenshot: pngImage });
  const first = feedback.batch.annotations[0];
  feedback.batch.annotations[1].capture.path = "/about/";
  feedback.batch.annotations[1].capture.url = preview + "/about/";
  first.marks = [{ id: first.id, kind: "line", color: "red", points: [{ x: 1, y: 2 }, { x: 20, y: 30 }] }];
  const receipt = await receiveRound(feedback, { project, origin: preview }, reviewer, pulls);
  const round = receipt!.id;
  await database()`UPDATE qa_comments SET done_at=now() WHERE round_id=${round} AND id=${first.id}`;

  mocks.sessionUser.mockResolvedValueOnce(null);
  expect((await startLaunch(startRequest(round), context(round))).headers.get("location")).toBe("/sign-in");
  mocks.sessionUser.mockResolvedValue(reviewer);
  expect((await startLaunch(startRequest(round, preview), context(round))).status).toBe(403);
  const launched = await startLaunch(startRequest(round), context(round));
  expect(launched.status).toBe(303);
  const location = new URL(launched.headers.get("location")!);
  expect(location.origin).toBe(preview);
  expect(location.searchParams.get("qa-round")).toBe(round);
  expect(location.hash).toBe("");
  const launch = location.searchParams.get("qa-round-launch")!;
  expect(launch).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(launched.headers.get("set-cookie")).toContain("HttpOnly");
  const cookie = launched.headers.get("set-cookie")!.split(";")[0];
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  expect((await completeLaunch(finishRequest(round, challenge, launch, ""), context(round))).headers.get("location")).toContain("/dashboard/");
  const wrong = await completeLaunch(finishRequest(round, challenge, launch, cookie, "https://another.example"), context(round));
  expect(wrong.headers.get("location")).toContain("/dashboard/");
  const authorized = await completeLaunch(finishRequest(round, challenge, launch, cookie), context(round));
  expect(new URL(authorized.headers.get("location")!).searchParams.has("qa-round-launch")).toBe(false);
  expect((await completeLaunch(finishRequest(round, challenge, launch, cookie), context(round))).headers.get("location")).toContain("/dashboard/");
  const code = new URLSearchParams(new URL(authorized.headers.get("location")!).hash.slice(1)).get("qa-round-code")!;
  expect((await read(readRequest(round, code), context(round))).status).toBe(401);
  expect((await exchange(exchangeRequest(round, code, randomBytes(32).toString("base64url")), context(round))).status).toBe(401);
  expect((await exchange(exchangeRequest(round, code, verifier, "https://another.example"), context(round))).status).toBe(401);
  const { token } = await (await exchange(exchangeRequest(round, code, verifier), context(round))).json();
  expect((await exchange(exchangeRequest(round, code, verifier), context(round))).status).toBe(401);

  expect((await read(readRequest(round), context(round))).status).toBe(401);
  expect((await read(readRequest(round, token, "", "https://another.example"), context(round))).status).toBe(401);
  const other = "a".repeat(64);
  expect((await read(readRequest(other, token), context(other))).status).toBe(401);

  const response = await read(readRequest(round, token), context(round));
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const { notes, dashboard } = await response.json();
  expect(dashboard).toContain(round);
  expect(notes.map((note: { comment: string }) => note.comment)).toEqual(["First note", "Other page"]);
  expect(notes[0]).toMatchObject({ done: true, image: true, drawing: true });
  expect(notes[1]).toMatchObject({ done: false, drawing: false, capture: { path: "/about/" } });
  expect(notes[0]).not.toHaveProperty("marks");
  expect(notes[0]).not.toHaveProperty("screenshot");
  expect(notes[0]).not.toHaveProperty("checkOff");

  const drawing = await read(readRequest(round, token, `?drawing=${first.id}`), context(round));
  expect(await drawing.json()).toEqual(first.marks);
  const query = `?image=${first.id.toUpperCase()}`;
  expect((await read(readRequest(round, "", query), context(round))).status).toBe(401);
  expect((await read(readRequest(round, token, query, "https://another.example"), context(round))).status).toBe(401);
  expect((await read(readRequest(other, token, query), context(other))).status).toBe(401);
  for (const id of ["-".repeat(36), randomUUID()]) {
    expect((await read(readRequest(round, token, `?image=${id}`), context(round))).status).toBe(404);
  }
  const image = await read(readRequest(round, token, query), context(round));
  expect(image.headers.get("access-control-allow-origin")).toBe(preview);
  expect(image.headers.get("cache-control")).toBe("private, no-store");
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(pngImage.split(",")[1]);
});

it("serves a dashboard screenshot with a session or a pass for that round", async () => {
  const feedback = widgetExport({ screenshot: pngImage });
  const comment = "abcd1234-0000-4000-8000-000000000001";
  feedback.batch.annotations[0].id = comment;
  const { id: round } = (await receiveRound(feedback, { project, origin: preview }, reviewer, pulls))!;
  const get = (note = comment, pass = "") => dashboardImage(
    new Request(`${studio}/dashboard/image/${round}/${note}?pass=${pass}`),
    { params: Promise.resolve({ round, comment: note }) },
  );
  mocks.hasSession.mockResolvedValue(false);
  expect((await get()).status).toBe(401);
  expect((await get(comment, await issueImagePass("a".repeat(64)))).status).toBe(401);
  const delegated = await get(comment, await issueImagePass(round));
  mocks.hasSession.mockResolvedValue(true);
  const signedIn = await get();
  for (const image of [delegated, signedIn]) {
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toBe("private, no-store");
    expect(image.headers.get("x-content-type-options")).toBe("nosniff");
    expect(image.headers.has("access-control-allow-origin")).toBe(false);
    expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(pngImage.split(",")[1]);
  }
  for (const id of [comment.toUpperCase(), "-".repeat(36), randomUUID()]) {
    expect((await get(id)).status).toBe(404);
  }
});
