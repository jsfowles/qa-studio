import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET as readImage } from "@/app/dashboard/image/[round]/[comment]/route";
import { POST as sendRound } from "@/app/api/qa-submissions/route";
import { PUT as sendImage } from "@/app/api/qa-submissions/[round]/images/[comment]/route";
import { database } from "@/server/database";
import { handoffPrompt, listRounds, removeFromDashboard, roundComments, roundExport, roundPreview } from "@/server/dashboard";
import { exchangeCode, issueCode } from "@/server/preview-access";
import { attachImage, receiveRound } from "@/server/round-intake";
import { pngImage, preview, widgetExport } from "./support/export";
import { startTestDatabase } from "./support/postgres";

// Nobody is signed in to the dashboard in these tests.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

const reviewer = { name: "Sam Reviewer", email: "sam@example.com" };
const noPulls = { forBranch: async () => null, details: async () => null };
// Each test gets its own project so rounds from one cannot number another's.
const fresh = () => {
  const project = `checks/${randomUUID()}`;
  return { project, from: { project, origin: preview } };
};
const pngBytes = Buffer.from(pngImage.split(",")[1], "base64");

let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.QA_GOOGLE_CLIENT_ID = "test-client";
  process.env.QA_GOOGLE_DOMAIN = "example.com";
  process.env.QA_SESSION_SECRET = "0123456789abcdef0123456789abcdef";
  stop = await startTestDatabase();
});
afterAll(() => stop());

it("applies each migration once", async () => {
  const { migrate } = await import("../scripts/setup-storage.mjs");
  const { database } = await import("@/server/database");
  expect(await migrate(database())).toEqual([]);
  expect((await database()`SELECT name FROM qa_migrations ORDER BY name`).map((row) => row.name)).toEqual([
    "001-rounds-and-sessions.sql",
    "002-one-session-rule.sql",
    "003-check-offs.sql",
  ]);
});

it("numbers rounds within their session", async () => {
  const { project, from } = fresh();
  const send = (branch: string, comment: string) =>
    receiveRound(widgetExport({ project, branch, comments: [comment] }), from, reviewer, noPulls);

  await send("jakef/grow-130-cards", "First pass.");
  await send("jakef/grow-130-cards", "Second pass.");
  await send("jakef/grow-131-footer", "Another ticket.");

  const rounds = (await listRounds(project)).map((r) => [r.session, r.number, r.reviewer]);
  expect(rounds).toHaveLength(3);
  expect(rounds).toEqual(
    expect.arrayContaining([
      ["GROW-130", 1, "Sam Reviewer"],
      ["GROW-130", 2, "Sam Reviewer"],
      ["GROW-131", 1, "Sam Reviewer"],
    ]),
  );
});

it("returns the first round when the same comments are sent again", async () => {
  const { project, from } = fresh();
  const sent = widgetExport({ project, branch: "jakef/grow-140-retry" });

  const first = await receiveRound(sent, from, reviewer, noPulls);
  const again = await receiveRound(sent, from, reviewer, noPulls);

  expect(first).toMatchObject({ status: "created", comments: 1 });
  expect(again).toEqual({ ...first, status: "duplicate" });
  expect(await listRounds(project)).toHaveLength(1);
});

it("files a round under the pull request its branch opened", async () => {
  const { project, from } = fresh();
  const pulls = {
    forBranch: async () => ({ ref: "1544", title: "Add comparison cards", merged: null }),
    details: async () => null,
  };

  await receiveRound(widgetExport({ project, branch: "jakef/cards" }), from, reviewer, pulls);

  expect(await listRounds(project)).toMatchObject([{ ref: "1544", session: "1544", number: 1, pr_title: "Add comparison cards" }]);
});

it("keeps an image sent with its comment", async () => {
  const { project, from } = fresh();
  const sent = widgetExport({ project, screenshot: pngImage });

  const receipt = await receiveRound(sent, from, reviewer, noPulls);

  expect((await roundExport(receipt!.id))?.feedback.batch.annotations[0].screenshot).toBe(pngImage);
});

it("hands off a round with its project's brief and a day-long link to each image", async () => {
  const project = "mangomint/mt-grove";
  const sent = widgetExport({ project, branch: "main", comments: ["Match this reference.", "No image here."], screenshot: pngImage });
  sent.batch.annotations[0].imageType = "upload";
  sent.batch.annotations[1].screenshot = null;

  const { id } = (await receiveRound(sent, { project, origin: preview }, reviewer, noPulls))!;
  const round = (await roundPreview(id))!;
  const prompt = await handoffPrompt(round, "https://qa.example");

  expect(round.feedback).not.toHaveProperty("prompt");
  expect(prompt).toContain("left 2 comments.");
  expect(prompt).toContain(`Round: mt-www feedback · id ${sent.batch.id} · sent ${sent.exportedAt}`);
  expect(prompt).toMatch(/Reviewed at: \S+\nBranch: main\n<\/round>/);
  expect(prompt).toContain("<project_brief>\nStack: Astro, GSAP, Lenis. Pages are in `src/pages`.");
  expect(prompt).not.toMatch(/Round data|jq/);
  expect(prompt).toContain("- An image line gives a link that works for a day.");
  expect(prompt).toContain("- Run the checks in the brief once at the end. Do not commit or push.");
  expect(prompt).toContain("Image: none");

  const image = `https://qa.example/dashboard/image/${id}/${sent.batch.annotations[0].id}`;
  const link = prompt.match(/Image: uploaded reference, at (\S+)/)?.[1];
  expect(link).toContain(`${image}?pass=`);
  const read = (url: string, round = id) =>
    readImage(new Request(url), { params: Promise.resolve({ round, comment: sent.batch.annotations[0].id }) });
  const found = await read(link!);
  expect(found.status).toBe(200);
  expect(Buffer.from(await found.arrayBuffer())).toEqual(pngBytes);
  expect((await read(image)).status).toBe(401);
  expect((await read(`${image}?pass=not-a-pass`)).status).toBe(401);

  // One comment handed off alone keeps its number in the round, and needs no pass without an image.
  const second = await handoffPrompt(round, "https://qa.example", sent.batch.annotations[1].id);
  expect(second).toContain("left 1 comment.");
  expect(second).toContain(`<comment n="2" id="${sent.batch.annotations[1].id.slice(0, 8)}"`);
  expect(second).not.toContain('<comment n="1"');
  expect(second).not.toMatch(/pass=|image line gives a link/);

  // A pass opens the images of its own round only.
  const other = (await receiveRound(widgetExport({ project, comments: ["Another round."], screenshot: pngImage }), { project, origin: preview }, reviewer, noPulls))!;
  expect((await read(link!, other.id)).status).toBe(401);
});

it("leaves image instructions out of a round with no images, and says when a project has no brief", async () => {
  const { project, from } = fresh();

  const { id } = (await receiveRound(widgetExport({ project }), from, reviewer, noPulls))!;
  const prompt = await handoffPrompt((await roundPreview(id))!, "https://qa.example");

  expect(prompt).toContain("<project_brief>\nNo project brief is included with this round.\n</project_brief>");
  expect(prompt).not.toMatch(/Round data|jq|image line gives a link|pass=/);
  expect(prompt).toContain("\n</round>");
  expect(prompt).not.toContain("not recorded");
});

it("adds an image that arrives after its comment, from the reviewer who sent the round", async () => {
  const { project, from } = fresh();
  const sent = widgetExport({ project, comments: ["With an image.", "Without one."] });
  const receipt = await receiveRound(sent, from, reviewer, noPulls);
  const [withImage] = sent.batch.annotations;
  const target = { round: receipt!.id, comment: withImage.id, project };
  const image = { type: "image/png", bytes: pngBytes };

  expect(await attachImage(target, { name: "Someone Else", email: "else@example.com" }, image)).toBe(false);
  expect(await attachImage({ ...target, comment: randomUUID() }, reviewer, image)).toBe(false);
  expect(await attachImage({ ...target, project: "another/project" }, reviewer, image)).toBe(false);
  expect(await attachImage(target, reviewer, { type: "image/jpeg", bytes: Buffer.from("an earlier image") })).toBe(true);
  expect(await attachImage(target, reviewer, image)).toBe(true);

  expect((await roundComments(receipt!.id)).map((comment) => comment.image)).toEqual([true, false]);
  expect((await roundExport(receipt!.id))?.feedback.batch.annotations[0].screenshot).toBe(pngImage);

  const { database } = await import("@/server/database");
  await database()`UPDATE qa_rounds SET handed_at=now() WHERE id=${receipt!.id}`;
  await attachImage(target, reviewer, { type: "image/jpeg", bytes: Buffer.from("sent after hand-off") });
  expect((await roundExport(receipt!.id))?.feedback.batch.annotations[0].screenshot).toBe(pngImage);
});

it("refuses an export that is not from the preview it was sent from", async () => {
  const { project, from } = fresh();

  expect(await receiveRound(widgetExport({ project, origin: "https://example.com" }), from, reviewer, noPulls)).toBeNull();
  expect(await receiveRound(widgetExport({ project: "another/project" }), from, reviewer, noPulls)).toBeNull();
  expect(await receiveRound({ format: "something-else" }, from, reviewer, noPulls)).toBeNull();
  expect(await listRounds(project)).toHaveLength(0);
});

it("takes a round and its image over HTTP from a signed-in reviewer on a project preview", async () => {
  const project = "mangomint/mt-www";
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const code = await issueCode({ ...reviewer, expires: Math.floor(Date.now() / 1000) + 3600 }, project, preview, challenge);
  const { token } = (await exchangeCode(project, preview, code!, verifier))!;
  const url = `https://qa.example/api/qa-submissions?project=${encodeURIComponent(project)}`;
  const sent = widgetExport({ pr: "1544", comments: [`Sent over HTTP ${randomUUID()}`] });
  const post = (headers: Record<string, string>, body = JSON.stringify(sent)) =>
    sendRound(new Request(url, { method: "POST", headers, body }));
  const signedIn = { Origin: preview, Authorization: `Bearer ${token}` };

  expect((await post({ Origin: "https://evil.example", "Content-Type": "application/json" })).status).toBe(403);
  expect((await post({ Origin: preview, "Content-Type": "application/json" })).status).toBe(401);
  expect((await post({ ...signedIn, "Content-Type": "text/plain" })).status).toBe(415);
  expect((await post({ ...signedIn, "Content-Type": "application/json" }, "{")).status).toBe(400);

  const created = await post({ ...signedIn, "Content-Type": "application/json" });
  expect(created.status).toBe(201);
  expect(created.headers.get("Access-Control-Allow-Origin")).toBe(preview);
  const { id, comments } = await created.json();
  expect(comments).toBe(1);
  expect((await post({ ...signedIn, "Content-Type": "application/json" })).status).toBe(200);

  const comment = sent.batch.annotations[0].id;
  const put = (headers: Record<string, string>, round = id) =>
    sendImage(new Request(`https://qa.example/api/qa-submissions/${round}/images/${comment}?project=${encodeURIComponent(project)}`, { method: "PUT", headers, body: pngBytes }), {
      params: Promise.resolve({ round, comment }),
    });
  expect((await put({ Origin: preview, "Content-Type": "image/png" })).status).toBe(401);
  expect((await put({ ...signedIn, "Content-Type": "image/gif" })).status).toBe(415);
  expect((await put({ ...signedIn, "Content-Type": "image/png" }, "0".repeat(64))).status).toBe(404);
  const tooLarge = await sendImage(
    new Request(`https://qa.example/api/qa-submissions/${id}/images/${comment}?project=${encodeURIComponent(project)}`, { method: "PUT", headers: { ...signedIn, "Content-Type": "image/png" }, body: Buffer.alloc(2_000_001) }),
    { params: Promise.resolve({ round: id, comment }) },
  );
  expect(tooLarge.status).toBe(413);
  expect((await put({ ...signedIn, "Content-Type": "image/png" })).status).toBe(204);
  expect((await roundComments(id))[0].image).toBe(true);
});

it("deletes only the chosen round, session or project, with its comments and images", async () => {
  const db = database();
  const { project } = fresh();
  const other = `${project}-other`;
  const ids: string[] = [];
  for (const owner of [project, other]) {
    await db`INSERT INTO qa_projects (id) VALUES (${owner})`;
    for (const ref of ["1", "2"]) {
      await db`INSERT INTO qa_reviews (project,ref) VALUES (${owner},${ref})`;
      for (const number of [1, 2]) {
        const id = randomUUID();
        const comment = randomUUID();
        await db`INSERT INTO qa_rounds (id,project,ref,session,number,export) VALUES (${id},${owner},${ref},${ref},${number},'{}')`;
        await db`INSERT INTO qa_comments VALUES (${id},${comment},1,'{}')`;
        await db`INSERT INTO qa_screenshots VALUES (${id},${comment},'image/png',${pngBytes})`;
        ids.push(id);
      }
    }
  }
  const remaining = async () =>
    (
      await db`SELECT r.id FROM qa_rounds r JOIN qa_comments c ON c.round_id=r.id
        JOIN qa_screenshots s ON s.round_id=c.round_id AND s.comment_id=c.id
        WHERE r.project IN (${project},${other})`
    ).map((row) => row.id).sort();

  await removeFromDashboard({ kind: "round", project, session: "1", id: ids[0] });
  expect(await remaining()).toEqual(ids.slice(1).sort());
  await removeFromDashboard({ kind: "session", project, session: "1" });
  expect(await remaining()).toEqual(ids.slice(2).sort());
  expect((await db`SELECT ref FROM qa_reviews WHERE project=${project}`).map((r) => r.ref)).toEqual(["2"]);
  await removeFromDashboard({ kind: "project", project });
  expect(await remaining()).toEqual(ids.slice(4).sort());
  expect(await db`SELECT id FROM qa_projects WHERE id=${project}`).toHaveLength(0);
});
