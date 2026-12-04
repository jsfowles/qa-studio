import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sessionUser: vi.fn() }));
vi.mock("@/server/auth", async (original) => ({
  ...(await original<typeof import("@/server/auth")>()),
  sessionUser: mocks.sessionUser,
}));

import * as access from "@/app/api/qa-submissions/access/route";
import { POST as requestCode } from "@/app/widget/sign-in/code/route";
import { startTestDatabase } from "./support/postgres";

const studio = "https://qa.example";
const project = "mangomint/mt-www";
const preview = "https://deploy-preview-1544--mangomint-www.netlify.app";
const reviewer = { name: "Sam Reviewer", email: "sam@example.com", expires: Math.floor(Date.now() / 1000) + 3600 };
const json = { "Content-Type": "application/json" };
const accessUrl = `${studio}/api/qa-submissions/access?project=${encodeURIComponent(project)}`;
const codeUrl = (origin: string) =>
  `${studio}/widget/sign-in/code?${new URLSearchParams({ project, origin })}`;
const pair = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const askForCode = (origin: string, challenge: string, from = studio) =>
  requestCode(new Request(codeUrl(origin), { method: "POST", headers: { ...json, Origin: from }, body: JSON.stringify({ challenge }) }));

let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.QA_GOOGLE_CLIENT_ID = "test-client";
  process.env.QA_GOOGLE_DOMAIN = "example.com";
  process.env.QA_SESSION_SECRET = "0123456789abcdef0123456789abcdef";
  stop = await startTestDatabase();
});
afterAll(() => stop());
beforeEach(() => mocks.sessionUser.mockResolvedValue(reviewer));

it("signs a reviewer in to a preview from code to grant", async () => {
  const { verifier, challenge } = pair();
  const issued = await askForCode(preview, challenge);
  expect(issued.status).toBe(200);
  const { code } = await issued.json();

  const exchanged = await access.POST(
    new Request(accessUrl, { method: "POST", headers: { ...json, Origin: preview }, body: JSON.stringify({ code, verifier }) }),
  );
  expect(exchanged.status).toBe(200);
  expect(exchanged.headers.get("Access-Control-Allow-Origin")).toBe(preview);
  const { token, expires } = await exchanged.json();
  expect(expires).toBe(reviewer.expires);

  const checked = await access.GET(new Request(accessUrl, { headers: { Origin: preview, Authorization: `Bearer ${token}` } }));
  expect(checked.status).toBe(200);
  expect(await checked.json()).toEqual({ expires: reviewer.expires });
});

it("asks a signed-out reviewer to sign in before issuing a code", async () => {
  mocks.sessionUser.mockResolvedValue(null);
  expect((await askForCode(preview, pair().challenge)).status).toBe(401);
});

it("issues codes only to the sign-in page, and only for a project's previews", async () => {
  expect((await askForCode(preview, pair().challenge, "https://evil.example")).status).toBe(403);
  expect((await askForCode("https://evil.example", pair().challenge)).status).toBe(403);
  expect((await askForCode(preview, "not-a-challenge")).status).toBe(400);
});

it("answers only a project's previews", async () => {
  const fromElsewhere = { Origin: "https://evil.example" };
  expect(access.OPTIONS(new Request(accessUrl, { method: "OPTIONS", headers: fromElsewhere })).status).toBe(403);
  expect((await access.GET(new Request(accessUrl, { headers: fromElsewhere }))).status).toBe(403);
  expect(access.OPTIONS(new Request(accessUrl, { method: "OPTIONS", headers: { Origin: preview } })).status).toBe(204);
});

it("offers only an allowed branch origin for the requested project", async () => {
  const headers = { Origin: "https://6b08ee1f4b5ae7454f730a58--mangomint-www.netlify.app" };
  const ask = (branchUrl: string) => access.GET(new Request(`${accessUrl}&${new URLSearchParams({ branchUrl })}`, { headers }));
  const supported = await ask(preview);
  expect(supported.status).toBe(403);
  expect(supported.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(supported.headers.get("Cache-Control")).toBe("no-store");
  expect(await supported.json()).toEqual({ branchUrl: preview });
  for (const target of [preview + "/pricing", preview + ":8443", "http://evil.example", "https://mt-grove.vercel.app"]) {
    const response = await ask(target);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("");
  }
});

it("rejects a missing or wrong grant", async () => {
  expect((await access.GET(new Request(accessUrl, { headers: { Origin: preview } }))).status).toBe(401);
  const badExchange = await access.POST(
    new Request(accessUrl, { method: "POST", headers: { ...json, Origin: preview }, body: JSON.stringify({ code: pair().verifier, verifier: pair().verifier }) }),
  );
  expect(badExchange.status).toBe(401);
});
