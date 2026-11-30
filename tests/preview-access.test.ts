import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { exchangeCode, issueCode, verifyGrant } from "../src/server/preview-access";
import { startTestDatabase } from "./support/postgres";

const project = "mangomint/mt-www";
const preview = "https://deploy-preview-1544--mangomint-www.netlify.app";
const otherPreview = "https://deploy-preview-1545--mangomint-www.netlify.app";
const reviewer = { name: "Sam Reviewer", email: "sam@example.com", expires: Math.floor(Date.now() / 1000) + 3600 };

const pair = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const signed = (token: string) => new Request("https://qa.example/", { headers: { Authorization: `Bearer ${token}` } });

let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.QA_GOOGLE_CLIENT_ID = "test-client";
  process.env.QA_GOOGLE_DOMAIN = "example.com";
  process.env.QA_SESSION_SECRET = "0123456789abcdef0123456789abcdef";
  stop = await startTestDatabase();
});
afterAll(() => stop());

it("turns a reviewer's code into a grant that names them, once", async () => {
  const { verifier, challenge } = pair();
  const code = await issueCode(reviewer, project, preview, challenge);
  const grant = await exchangeCode(project, preview, code!, verifier);

  expect(grant?.expires).toBe(reviewer.expires);
  expect(await verifyGrant(signed(grant!.token), project, preview)).toEqual({
    expires: reviewer.expires,
    name: "Sam Reviewer",
    email: "sam@example.com",
  });
  expect(await exchangeCode(project, preview, code!, verifier)).toBeNull();
});

it("gives nothing to a preview that did not make the challenge", async () => {
  const { verifier, challenge } = pair();
  const code = await issueCode(reviewer, project, preview, challenge);

  expect(await exchangeCode(project, preview, code!, pair().verifier)).toBeNull();
  expect(await exchangeCode(project, otherPreview, code!, verifier)).toBeNull();
  expect(await exchangeCode(project, preview, code!, verifier)).not.toBeNull();
});

it("keeps a grant to the project and preview it was issued for", async () => {
  const { verifier, challenge } = pair();
  const code = await issueCode(reviewer, project, preview, challenge);
  const { token } = (await exchangeCode(project, preview, code!, verifier))!;

  expect(await verifyGrant(signed(token), project, otherPreview)).toBeNull();
  expect(await verifyGrant(signed(token), "someone/else", preview)).toBeNull();
  expect(await verifyGrant(signed(token + "x"), project, preview)).toBeNull();
  expect(await verifyGrant(new Request("https://qa.example/"), project, preview)).toBeNull();
});

it("issues no code for a page that is not one of the project's previews", async () => {
  expect(await issueCode(reviewer, project, "https://example.com", pair().challenge)).toBeNull();
  expect(await issueCode(reviewer, "someone/else", preview, pair().challenge)).toBeNull();
});

it("refuses a code once the reviewer's sign-in has ended", async () => {
  const { verifier, challenge } = pair();
  const code = await issueCode({ ...reviewer, expires: Math.floor(Date.now() / 1000) - 1 }, project, preview, challenge);
  expect(await exchangeCode(project, preview, code!, verifier)).toBeNull();
});
