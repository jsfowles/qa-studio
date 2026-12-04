import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { GET as readIcon } from "@/app/dashboard/icon/route";
import { GET as readImage } from "@/app/dashboard/image/[round]/[comment]/route";
import { POST as sendRound } from "@/app/api/qa-submissions/route";
import { PUT as sendImage } from "@/app/api/qa-submissions/[round]/images/[comment]/route";
import { PUT as sendIcon } from "@/app/api/qa-submissions/icon/route";
import { POST as agentRequest } from "@/app/api/mcp/route";
import { markHandedOff, reopen } from "@/app/dashboard/actions";
import { hasSession, sessionUser } from "@/server/auth";
import { database } from "@/server/database";
import { handoffPrompt, linkBranch, listProjects, listRounds, removeFromDashboard, roundComments, roundExport, roundPreview } from "@/server/dashboard";
import { exchangeCode, issueCode } from "@/server/preview-access";
import { attachImage, receiveRound } from "@/server/round-intake";
import { feedbackSchema } from "@/widget/model";
import { pngImage, preview, widgetExport } from "./support/export";
import { startTestDatabase } from "./support/postgres";

// Nobody is signed in to the dashboard in these tests.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/server/auth", async (original) => ({
  ...await original<typeof import("@/server/auth")>(),
  hasSession: vi.fn(async () => false),
  sessionUser: vi.fn(async () => null),
}));

const reviewer = { name: "Sam Reviewer", email: "sam@example.com" };
const noPulls = { forCommit: async () => null, forBranch: async () => null, details: async () => null };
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
afterEach(() => {
  vi.mocked(after).mockReset();
  vi.mocked(sessionUser).mockResolvedValue(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("applies each migration once", async () => {
  const { migrate } = await import("../scripts/setup-storage.mjs");
  const { database } = await import("@/server/database");
  expect(await migrate(database())).toEqual([]);
  expect((await database()`SELECT name FROM qa_migrations ORDER BY name`).map((row) => row.name)).toEqual([
    "001-rounds-and-sessions.sql",
    "002-one-session-rule.sql",
    "003-check-offs.sql",
    "004-pr-author.sql",
    "004-project-icons.sql",
    "005-round-completion.sql",
    "006-round-handoff-actor.sql",
  ]);
});

it("counts all and open priorities per round and skips verified comments in the first high quote", async () => {
  const { project, from } = fresh();
  const feedback = widgetExport({ project, comments: ["Contrast", "Spacing", "Alignment", "Focus"] });
  feedback.batch.annotations[0].priority = "high";
  feedback.batch.annotations[2].priority = "high";
  feedback.batch.annotations[3].priority = "high";
  const { id } = (await receiveRound(feedback, from, reviewer, noPulls))!;
  await database()`UPDATE qa_comments SET done_at=now() WHERE round_id=${id} AND id=${feedback.batch.annotations[0].id}`;
  const next = widgetExport({ project, comments: ["Polish"] });
  next.batch.annotations[0].priority = "low";
  await receiveRound(next, from, reviewer, noPulls);
  expect(await listRounds(project)).toMatchObject([
    { count: 1, priorities: { high: 0, medium: 0, low: 1 },
      openCount: 1, openPriorities: { high: 0, medium: 0, low: 1 }, firstHigh: null },
    { count: 4, priorities: { high: 3, medium: 1, low: 0 },
      openCount: 3, openPriorities: { high: 2, medium: 1, low: 0 }, firstHigh: "Alignment" },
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
  expect((await listRounds(project, "GROW-130")).map(r => [r.session, r.number])).toEqual([
    ["GROW-130", 2], ["GROW-130", 1],
  ]);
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

  expect(first).toMatchObject({ status: "created", project, session: "GROW-140", number: 1, comments: 1 });
  expect(again).toEqual({ id: first?.id, status: "duplicate", comments: 1 });
  expect(await listRounds(project)).toHaveLength(1);
});

it("preserves order and inline images in a full 500-comment round", async () => {
  const { project, from } = fresh();
  const sent = widgetExport({ project, comments: Array.from({ length: 500 }, (_, i) => `Comment ${i + 1}`) });
  sent.batch.annotations[0].screenshot = "data:image/jpeg;base64,/9j/2Q==";
  sent.batch.annotations[249].screenshot = "data:image/webp;base64,UklGRg==";
  sent.batch.annotations[499].screenshot = pngImage;
  const receipt = await receiveRound(sent, from, reviewer, noPulls);
  expect(receipt).toMatchObject({ status: "created", comments: 500, number: 1 });
  const saved = await roundExport(receipt!.id);
  expect(saved?.feedback.batch.annotations).toEqual(feedbackSchema.parse(sent).batch.annotations);
  sent.batch.annotations.reverse();
  expect(await receiveRound(sent, from, reviewer, noPulls)).toEqual({
    status: "duplicate", comments: 500, id: receipt!.id,
  });
});

it("recognizes a saved batch in either order and keeps subsequent edits", async () => {
  const { project, from } = fresh();
  const sent = widgetExport({ project, comments: ["First", "Second"] });
  const send = () => receiveRound(sent, from, reviewer, noPulls);
  const original = await send();
  sent.batch.annotations.reverse();
  sent.project.previewUrl = preview + "/another-page";
  expect(await send()).toMatchObject({ status: "duplicate", id: original!.id });
  sent.batch.annotations[0].comment = "Revised feedback";
  const edited = await send();
  expect(edited).toMatchObject({ status: "created", number: 2 });
  expect(await send()).toMatchObject({ status: "duplicate", id: edited!.id });
  expect((await roundComments(edited!.id))[0].comment).toBe("Revised feedback");
});

it.each(["current", "legacy"])("keeps each reviewer's receipt and images separate for a %s round", async (formula) => {
  const { project, from } = fresh();
  const sent = feedbackSchema.parse(widgetExport({ project }));
  const other = { name: "Another reviewer", email: "another@example.com" };
  const [comment] = sent.batch.annotations;
  let firstId: string;
  if (formula === "legacy") {
    const { annotations, ...batch } = sent.batch;
    firstId = createHash("sha256").update(JSON.stringify([sent.project, annotations])).digest("hex");
    const db = database();
    await db`INSERT INTO qa_projects VALUES (${project})`;
    await db`INSERT INTO qa_reviews(project,ref) VALUES (${project},'none')`;
    await db`INSERT INTO qa_rounds(id,project,ref,session,number,reviewer_name,reviewer_email,export)
      VALUES (${firstId},${project},'none','none',1,${reviewer.name},${reviewer.email},${db.json({ ...sent, batch })})`;
    await db`INSERT INTO qa_comments VALUES (${firstId},${comment.id},0,${db.json(comment)})`;
  } else {
    const first = await receiveRound(sent, from, reviewer, noPulls);
    expect(first?.status).toBe("created");
    firstId = first!.id;
  }
  const second = await receiveRound(sent, from, other, noPulls);
  expect(second).toMatchObject({ status: "created", number: 2 });
  expect(second!.id).not.toBe(firstId);
  const target = { project, origin: preview, round: second!.id, comment: comment.id };
  const image = { type: "image/png", bytes: pngBytes };
  expect(await attachImage({ ...target, round: firstId }, other, image)).toBe(false);
  expect(await attachImage(target, other, image)).toBe(true);
  expect((await roundExport(second!.id))?.feedback.batch.annotations[0].screenshot).toBe(pngImage);
  for (const page of [sent.project.previewUrl, preview + "/retry"]) {
    sent.project.previewUrl = page;
    expect(await receiveRound(sent, from, reviewer, noPulls)).toMatchObject({ status: "duplicate", id: firstId });
    expect(await receiveRound(sent, from, other, noPulls)).toMatchObject({ status: "duplicate", id: second!.id });
  }
  expect(await listRounds(project)).toHaveLength(2);
});

it.each([false, true])("continues the branch session after PR discovery, linked first: %s", async (linked) => {
  const { project, from } = fresh();
  const branch = "feature";
  const send = () => receiveRound(widgetExport({ project, branch }), from, reviewer);
  vi.stubEnv("QA_GITHUB_TOKEN", "test");
  const lookup = vi.fn().mockResolvedValue(Response.json([]));
  vi.stubGlobal("fetch", lookup);
  await send();
  lookup.mockImplementation(async () => Response.json([{ number: 42, title: "Feature", state: "open" }]));
  if (linked) await linkBranch(project, branch, branch);
  await send();
  await send();
  const rounds = await listRounds(project);
  expect(rounds.map(({ session, number }) => [session, number])).toEqual([[branch, 3], [branch, 2], [branch, 1]]);
});

it("prefers the established PR session over a newer unresolved branch, and a branch ticket over both", async () => {
  const { project, from } = fresh();
  const send = (branch: string, pr?: string) =>
    receiveRound(widgetExport({ project, branch, pr }), from, reviewer, noPulls);
  await send("jakef/GROW-123-first", "42");
  await send("reused");
  expect(await send("reused", "42")).toMatchObject({ session: "GROW-123", number: 2 });
  expect(await send("jakef/GROW-456-new", "42")).toMatchObject({ session: "GROW-456", number: 1 });
});

it.each([
  [null, "GROW-123"],
  ["GROW-456 updated", "GROW-456"],
])("uses the effective PR title for a first round when GitHub returns %s", async (title, session) => {
  const { project, from } = fresh();
  const db = database();
  await db`INSERT INTO qa_projects VALUES (${project})`;
  await db`INSERT INTO qa_reviews(project,ref,title) VALUES (${project},'42','GROW-123 original')`;
  const file = widgetExport({ project, pr: "42" });
  const pulls = { ...noPulls, details: async () => title ? { title, merged: null, author: null } : null };
  expect(await receiveRound(file, from, reviewer, pulls)).toMatchObject({ status: "created", session, number: 1 });
});

it("keeps a new PR out of a reused branch session already linked to another PR", async () => {
  const { project, from } = fresh();
  const send = (pr?: string) =>
    receiveRound(widgetExport({ project, branch: "feature", pr }), from, reviewer, noPulls);
  await send();
  expect(await send("12")).toMatchObject({ session: "feature", number: 2 });
  expect(await send("31")).toMatchObject({ session: "31", number: 1 });
});

it("starts a fresh session when a branch is reused or its normalized key is taken", async () => {
  const { project, from } = fresh();
  const send = (branch: string, pr?: string) =>
    receiveRound(widgetExport({ project, branch, pr }), from, reviewer, noPulls);
  const branch = "work/feature";
  expect(await send(branch)).toMatchObject({ session: "work-feature", number: 1 });
  expect(await send(branch, "12")).toMatchObject({ session: "work-feature", number: 2 });
  expect(await send(branch)).toMatchObject({ session: "work-feature~2", number: 1 });
  expect(await send(branch)).toMatchObject({ session: "work-feature~2", number: 2 });
  expect(await send("work-feature")).toMatchObject({ session: "work-feature~3", number: 1 });
  expect(await send(branch, "31")).toMatchObject({ session: "work-feature~2", number: 3 });
  expect(await send(branch, "12")).toMatchObject({ session: "work-feature", number: 3 });
});

it("keeps a merged commit with its original PR when the branch is reused", async () => {
  const { project, from } = fresh();
  const branch = "feature";
  const send = (pr?: string) => {
    const payload = widgetExport({ project, branch, pr });
    payload.project.commit = "a".repeat(40);
    return receiveRound(payload, from, reviewer);
  };
  let merged = false;
  const original = { number: 12, title: "First feature" };
  vi.stubEnv("QA_GITHUB_TOKEN", "test");
  const lookup = vi.fn(async (url: string) => {
    if (url.includes("/commits/")) return Response.json([merged
      ? { ...original, state: "closed", merged_at: "2026-01-02T00:00:00Z" }
      : { ...original, state: "open" }]);
    if (url.includes("/pulls?")) return Response.json([{ ...original, number: merged ? 31 : 12, state: "open" }]);
    return Response.json({ number: 50, title: "Explicit PR" });
  });
  vi.stubGlobal("fetch", lookup);
  expect(await send()).toMatchObject({ session: "12", number: 1 });
  merged = true;
  expect(await send()).toMatchObject({ session: "12", number: 2 });
  lookup.mockClear();
  expect(await send("50")).toMatchObject({ session: "50", number: 1 });
  expect(lookup.mock.calls.map(([url]) => url)).toEqual([`https://api.github.com/repos/${project}/pulls/50`]);
});

it("files a round under the pull request its branch opened", async () => {
  const { project, from } = fresh();
  const pulls = {
    ...noPulls,
    forBranch: async () => ({ ref: "1544", title: "Add comparison cards", merged: null, author: "sam-dev", open: true }),
    details: async () => null,
  };

  await receiveRound(widgetExport({ project, branch: "jakef/cards" }), from, reviewer, pulls);

  expect(await listRounds(project)).toMatchObject([{ ref: "1544", session: "1544", number: 1, pr_title: "Add comparison cards", pr_author: "sam-dev" }]);
});

it("does not relink a commit-bearing round to a closed PR on a reused branch", async () => {
  const { project, from } = fresh();
  const branch = "reused";
  const recent = widgetExport({ project, branch });
  recent.project.commit = "a".repeat(40);
  await receiveRound(recent, from, reviewer, noPulls);
  await receiveRound(widgetExport({ project, branch }), from, reviewer, noPulls);
  vi.stubEnv("QA_GITHUB_TOKEN", "test");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ number: 42, title: "Old PR", state: "closed" }])));
  try {
    await linkBranch(project, branch, branch);
    expect(await listRounds(project)).toEqual(expect.arrayContaining([
      expect.objectContaining({ number: 1, ref: "none" }),
      expect.objectContaining({ number: 2, ref: "42" }),
    ]));
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("keeps the box PR and branch available without GitHub credentials", async () => {
  const { project, from } = fresh();
  const branch = "jakef/preview";
  const sent = widgetExport({ project, branch, pr: "7763" });
  sent.project.commit = "a".repeat(40);
  vi.stubEnv("QA_GITHUB_TOKEN", "");
  try {
    const receipt = await receiveRound(sent, from, reviewer);
    expect(await listRounds(project)).toMatchObject([{ ref: "7763", number: 1, pr_title: null }]);
    expect((await roundExport(receipt!.id))?.feedback.project).toMatchObject(sent.project);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([undefined, "jakef/preview"])("uses the commit when branch %s has no PR match", async (branch) => {
  const { project, from } = fresh();
  const payload = widgetExport({ project, branch });
  payload.project.commit = "a".repeat(40);
  const forCommit = vi.fn(async () => ({ ref: "7763", title: "Add QA Studio", merged: null, author: "sam-dev" }));
  await receiveRound(payload, from, reviewer, { ...noPulls, forCommit });
  expect(forCommit).toHaveBeenCalledWith(project, payload.project.commit);
  expect(await listRounds(project)).toMatchObject([{ ref: "7763", session: "7763", number: 1 }]);
});

it("keeps an image sent with its comment", async () => {
  const { project, from } = fresh();
  const sent = widgetExport({ project, screenshot: pngImage });

  const receipt = await receiveRound(sent, from, reviewer, noPulls);

  expect((await roundExport(receipt!.id))?.feedback.batch.annotations[0].screenshot).toBe(pngImage);
});

it("copies oversized rounds without images and still copies each comment's image", async () => {
  const { project, from } = fresh();
  const comments = Array.from({ length: 7 }, (_, index) => `Screenshot ${index + 1}`);
  const sent = widgetExport({ project, comments });
  const { id } = (await receiveRound(sent, from, reviewer, noPulls))!;
  const bytes = Buffer.alloc(2_000_000);
  for (const { id: comment } of sent.batch.annotations) {
    expect(await attachImage({ round: id, comment, ...from }, reviewer, { type: "image/png", bytes })).toBe(true);
  }

  const all = await roundExport(id);
  expect(all?.imagesOmitted).toBe(true);
  expect(all?.feedback.batch.annotations.map(({ screenshot }) => screenshot)).toEqual(Array(7).fill(null));
  const one = await roundExport(id, sent.batch.annotations[0].id);
  expect(one?.imagesOmitted).toBe(false);
  expect(one?.feedback.batch.annotations[0].screenshot).toHaveLength("data:image/png;base64,".length + Math.ceil(bytes.length / 3) * 4);
  const preview = await roundPreview(id);
  expect(preview?.feedback.batch.annotations[0].screenshot).toEqual({ type: "image/png", bytes: bytes.length });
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
  const data = JSON.parse(prompt.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  expect(data.round).toEqual({ title: "mt-www feedback", id: sent.batch.id, sent: sent.exportedAt });
  expect(data.preview).toMatchObject({ project, branch: "main", page: sent.project.previewUrl });
  expect(prompt).toContain("<project_brief>\nStack: Astro, GSAP, Lenis. Pages are in `src/pages`.");
  expect(prompt).not.toMatch(/Round data|jq/);
  expect(prompt).toContain("- The image location is a link that works for a day.");
  expect(prompt).toContain("- Run the checks in the brief once at the end. Do not commit or push.");
  expect(data.comments[1].previewEvidence).not.toHaveProperty("image");

  const image = `https://qa.example/dashboard/image/${id}/${sent.batch.annotations[0].id}`;
  expect(data.comments[0].previewEvidence.image.kind).toBe("upload");
  const link = data.comments[0].previewEvidence.image.location as string;
  expect(link).toContain(`${image}?pass=`);
  const read = (url: string, round = id) =>
    readImage(new Request(url), { params: Promise.resolve({ round, comment: sent.batch.annotations[0].id }) });
  const found = await read(link!);
  expect(found.status).toBe(200);
  expect(Buffer.from(await found.arrayBuffer())).toEqual(pngBytes);
  expect((await read(image)).status).toBe(401);
  expect((await read(`${image}?pass=not-a-pass`)).status).toBe(401);

  // One comment handed off alone keeps its number in the round, and needs no pass without an image.
  // Older rounds can have one-based positions, and deleting a comment can leave gaps.
  await database()`UPDATE qa_comments SET position=position * 2 + 1 WHERE round_id=${id}`;
  const secondId = sent.batch.annotations[1].id;
  const one = (await roundPreview(id, secondId))!;
  expect(one.feedback.batch.annotations).toEqual([round.feedback.batch.annotations[1]]);
  expect((await roundPreview(id, secondId.toUpperCase()))?.feedback).toEqual(one.feedback);
  const second = await handoffPrompt(one, "https://qa.example");
  expect(second).toContain("left 1 comment.");
  const secondData = JSON.parse(second.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  expect(secondData.comments).toMatchObject([{ number: 2, id: secondId }]);
  expect(second).not.toMatch(/pass=|image location is a link/);
  const singleExport = await roundExport(id, sent.batch.annotations[0].id);
  expect(singleExport?.feedback.batch.annotations).toMatchObject([{ id: sent.batch.annotations[0].id, screenshot: pngImage }]);
  expect((await roundExport(id, "missing"))?.feedback.batch.annotations).toEqual([]);
  expect((await roundExport(id, secondId.replaceAll("-", "")))?.feedback.batch.annotations).toEqual([]);

  // A pass opens the images of its own round only.
  const other = (await receiveRound(widgetExport({ project, comments: ["Another round."], screenshot: pngImage }), { project, origin: preview }, reviewer, noPulls))!;
  expect((await read(link!, other.id)).status).toBe(401);
});

it("leaves image instructions out of a round with no images, and says when a project has no brief", async () => {
  const { project, from } = fresh();

  const { id } = (await receiveRound(widgetExport({ project }), from, reviewer, noPulls))!;
  const prompt = await handoffPrompt((await roundPreview(id))!, "https://qa.example");

  expect(prompt).toContain("<project_brief>\nNo project brief is included with this round.\n</project_brief>");
  expect(prompt).not.toMatch(/Round data|jq|image location is a link|pass=/);
  expect(prompt).toContain("\n</qa_data>");
  expect(prompt).not.toContain("not recorded");
});

it("carries Mira's earlier check into rephrased feedback on another field in the same session", async () => {
  const project = "mangomint/mt-mira-astro";
  const reviewed = "https://mt-mira-astro-ie6arq4c8-mangomint.vercel.app";
  const updated = "https://mt-mira-astro-git-jakef-grow-191-mira-website-94fa60-mangomint.vercel.app";
  const branch = "jakef/grow-191-mira-website";
  const earlier = widgetExport({ project, branch, origin: reviewed, comments: ["for the text inputs use the hover and selected states that are in figma", "The footer logo needs more padding."] });
  const [name, unrelated] = earlier.batch.annotations;
  Object.assign(name.capture, { url: `${reviewed}/`, path: "/", selector: "#name" });
  Object.assign(unrelated.capture, { url: `${reviewed}/`, path: "/", selector: "#footer" });
  const { id: first } = (await receiveRound(earlier, { project, origin: reviewed }, reviewer, noPulls))!;
  const db = database();
  const check = {
    url: `${updated}/`, viewport: { width: 1512, height: 786 },
    commit: "4c4f5930eaf23e4a5835d9bb0bdf527ee675b6da",
    interaction: "Hovered and focused the Name input.",
    result: "The input rests at 50% white. Hover shows a white fill with a 20 px shadow. Focus keeps the white fill, uses a 10 px shadow, and shows the focus ring.",
  };
  await db`UPDATE qa_comments SET done_at=now(), check_off=${db.json(check)} WHERE round_id=${first}`;
  const other = widgetExport({ project, branch: "jakef/grow-202-pricing", origin: updated });
  Object.assign(other.batch.annotations[0].capture, { url: `${updated}/`, path: "/", selector: "#email" });
  const otherId = (await receiveRound(other, { project, origin: updated }, reviewer, noPulls))!.id;
  await db`UPDATE qa_comments SET done_at=now(), check_off=${db.json({ ...check, result: "Separate ticket" })} WHERE round_id=${otherId}`;

  const next = widgetExport({ project, branch, origin: updated, comments: [
    "all the selected states are still not matching figma", "-5px between the button and inquiry link",
  ] });
  const [repeat, gap] = next.batch.annotations;
  Object.assign(repeat.capture, { url: `${updated}/`, path: "/", selector: "#email" });
  repeat.capture.viewport = { width: 1421, height: 786, scrollX: 0, scrollY: 0 };
  Object.assign(gap.capture, { url: `${updated}/`, path: "/", selector: "#pricing" });
  gap.capture.viewport = { width: 390, height: 844, scrollX: 0, scrollY: 0 };
  const { id } = (await receiveRound(next, { project, origin: updated }, reviewer, noPulls))!;
  const prompt = await handoffPrompt((await roundPreview(id))!, "https://qa.example");
  const data = JSON.parse(prompt.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  expect(data.previousCheckOffs).toEqual({
    [repeat.id]: [{ round: 1, commentId: name.id, commentText: name.comment, match: "related-text", reopened: false, checkOff: check }],
  });
  expect(prompt).toContain("Measure the rendered baseline on the build the reviewer saw");
  expect(prompt).not.toContain("Separate ticket");
  expect((await roundExport(id))!.feedback.batch.annotations).toEqual(next.batch.annotations);
});

it("carries Grove's full trigger into a reopened comment and a later carryover", async () => {
  const project = "mangomint/mt-grove";
  const origin = "https://mt-grove-git-jakef-grove-qa-dec2-mangomint.vercel.app";
  const from = { project, origin };
  const sent = widgetExport({ project, branch: "main", origin, comments: ["The perks section is blank after RSVP."] });
  const [perks] = sent.batch.annotations;
  Object.assign(perks.capture, { url: `${origin}/`, path: "/", selector: "#perks" });
  perks.capture.viewport = { width: 1421, height: 786, scrollX: 0, scrollY: 1366 };
  const { id: first } = (await receiveRound(sent, from, reviewer, noPulls))!;
  const db = database();
  const check = {
    url: `${origin}/`, viewport: { width: 1421, height: 786 },
    commit: "05258a22296dae7112f1b8b565b73259e644b728",
    interaction: "Accepted via the test RSVP response, resized through the mobile breakpoint, and scrolled back to the original y=1366.",
    result: "All 20 checked perks elements, including the icons and copy, are visible on desktop.",
  };
  await db`UPDATE qa_comments SET reopened_at=now(), check_off=${db.json(check)} WHERE round_id=${first}`;
  const original = (await roundPreview(first, perks.id))!;
  const reopened = await handoffPrompt(original, "https://qa.example");
  expect(reopened).toContain("Replay the full trigger");
  expect(reopened).toContain(check.interaction);
  expect(reopened).toContain(check.result);


  const next = widgetExport({ project, branch: "main", origin, comments: ["A new comment."] });
  next.batch.annotations.unshift(perks);
  const { id } = (await receiveRound(next, from, reviewer, noPulls))!;
  const prompt = await handoffPrompt((await roundPreview(id, perks.id))!, "https://qa.example");
  const data = JSON.parse(prompt.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  expect(data.comments).toHaveLength(1);
  expect(data.previousCheckOffs).toEqual({
    [perks.id]: [{ round: original.number, commentId: perks.id, commentText: perks.comment, match: "same-comment", reopened: true, checkOff: check }],
  });
});

it("keeps the full path of an older freehand mark in the handoff", async () => {
  const { project, from } = fresh();
  const sent = widgetExport({ project });
  const { id } = (await receiveRound(sent, from, reviewer, noPulls))!;
  const points = [{ x: 10, y: 10 }, { x: 20, y: 30 }, { x: 30, y: 10 }];
  const sql = database();
  await sql`UPDATE qa_comments SET annotation=jsonb_set(annotation,'{marks}',${sql.json([{ kind: "draw", points }])}) WHERE round_id=${id}`;

  const prompt = await handoffPrompt((await roundPreview(id))!, "https://qa.example");
  const data = JSON.parse(prompt.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  expect(data.comments[0].previewEvidence.marks[0]).toMatchObject({ kind: "draw", points });
});

it("adds an image that arrives after its comment, from the reviewer who sent the round", async () => {
  const { project, from } = fresh();
  const sent = widgetExport({ project, comments: ["With an image.", "Without one."] });
  const receipt = await receiveRound(sent, from, reviewer, noPulls);
  const [withImage] = sent.batch.annotations;
  const target = { round: receipt!.id, comment: withImage.id, project, origin: preview };
  const image = { type: "image/png", bytes: pngBytes };

  expect(await attachImage(target, { name: "Someone Else", email: "else@example.com" }, image)).toBe(false);
  expect(await attachImage({ ...target, comment: randomUUID() }, reviewer, image)).toBe(false);
  expect(await attachImage({ ...target, project: "another/project" }, reviewer, image)).toBe(false);
  expect(await attachImage({ ...target, origin: "https://deploy-preview-1550--mangomint-www.netlify.app" }, reviewer, image)).toBe(false);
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

const roundRequests = async (query = "") => {
  const project = "mangomint/mt-www";
  vi.stubEnv("QA_GITHUB_TOKEN", "");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const code = await issueCode({ ...reviewer, expires: Math.floor(Date.now() / 1000) + 3600 }, project, preview, challenge);
  const { token } = (await exchangeCode(project, preview, code!, verifier))!;
  const url = `https://qa.example/api/qa-submissions?project=${encodeURIComponent(project)}${query}`;
  const sent = widgetExport({ pr: "1544", comments: [`Sent over HTTP ${randomUUID()}`] });
  const post = (headers: Record<string, string>, body = JSON.stringify(sent)) =>
    sendRound(new Request(url, { method: "POST", headers, body }));
  const signedIn = { Origin: preview, Authorization: `Bearer ${token}` };
  const submit = () => post({ ...signedIn, "Content-Type": "application/json" });
  return { project, sent, post, signedIn, submit };
};

const webhook = "https://hooks.slack.com/services/T000/B000/test-key";
const dashboard = "https://qa.example";
const mockSlack = () => {
  const request = vi.fn<typeof fetch>();
  vi.stubEnv("QA_SLACK_WEBHOOK_URL", webhook);
  vi.stubEnv("QA_DASHBOARD_ORIGIN", dashboard);
  vi.stubGlobal("fetch", request);
  return request;
};
const deliver = async (index = vi.mocked(after).mock.calls.length - 1) => {
  const [task] = vi.mocked(after).mock.calls[index] ?? [];
  if (typeof task !== "function") throw new Error("Expected a scheduled Slack callback");
  await task();
};

it("posts once after a round's first handoff confirmation", async () => {
  const { project, from } = fresh();
  const { id } = (await receiveRound(widgetExport({ project, pr: "1544" }), from, reviewer, noPulls))!;
  const slack = mockSlack().mockResolvedValueOnce(new Response("ok"));

  await expect(markHandedOff(id)).rejects.toThrow("Sign in");
  expect(after).not.toHaveBeenCalled();

  vi.mocked(sessionUser).mockResolvedValue({ name: "Alex Handoff", email: "alex@example.com", expires: 0 });
  await Promise.all([markHandedOff(id), markHandedOff(id), markHandedOff("missing")]);
  vi.mocked(sessionUser).mockResolvedValue({ ...reviewer, expires: 0 });
  await markHandedOff(id);
  expect((await database()`SELECT handed_by FROM qa_rounds WHERE id=${id}`)[0].handed_by).toBe("Alex Handoff");
  expect(await listRounds(project)).toMatchObject([{ id, handed: true }]);
  expect(revalidatePath).toHaveBeenCalledWith("/dashboard", "layout");
  expect(after).toHaveBeenCalledOnce();
  expect(slack).not.toHaveBeenCalled();

  await deliver();
  expect(slack).toHaveBeenCalledOnce();
  const [destination, request] = slack.mock.calls[0];
  expect(destination).toBe(webhook);
  expect(JSON.parse(String(request?.body))).toMatchObject({
    text: `QA handoff confirmed\n${project} · Round 1 · PR #1544\nHandoff confirmed by Alex Handoff.\n0 of 1 comment checked off.\nOpen round: ${dashboard}/dashboard/${project}/1544?round=${id}`,
  });
});

it.each(["verification", "handoff", "both", "recheck after reopen", "legacy handoff"] as const)("announces a verified handoff once with %s", async (last) => {
  const token = "agent-token-0123456789abcdef0123456789";
  vi.stubEnv("QA_AGENT_TOKEN", token);
  const project = "mangomint/mt-www";
  const ticket = last === "handoff" ? "GROW-9821" : null;
  const branch = ticket ? `jakef/${ticket.toLowerCase()}-test` : `jakef/${randomUUID()}`;
  const sent = widgetExport({ project, branch, comments: ["Move the logo.", "Fix the link."] });
  const { id } = (await receiveRound(sent, { project, origin: preview }, reviewer, noPulls))!;
  const slack = mockSlack().mockImplementation(async () => new Response("ok"));
  const agent = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await agentRequest(new Request("https://qa.example/api/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { round: id, ...args } } }),
    }));
    const { result } = await response.json();
    expect(result.isError).toBe(false);
    return JSON.parse(result.content[0].text);
  };
  let { fetchedAt } = await agent("get_round");
  const [first, final] = sent.batch.annotations.map(({ id: comment }) => ({
    comment, url: preview, viewport: { width: 1280, height: 800 }, result: "The fix passed.",
  }));
  const verify = (checkOff: typeof first) => agent("check_off_comments", { fetchedAt, checkOffs: [checkOff] });
  const handoff = () => markHandedOff(id);
  const legacy = last === "legacy handoff";
  vi.mocked(sessionUser).mockResolvedValue({ name: null, email: "alex@example.com", expires: 0 });
  vi.mocked(hasSession).mockResolvedValue(true);
  try {
    if (legacy) await database()`UPDATE qa_rounds SET handed_at=now() WHERE id=${id}`;
    await verify(first);
    expect(after).not.toHaveBeenCalled();
    if (last === "verification") await handoff();
    if (last === "both") await Promise.all([verify(final), handoff()]);
    else {
      await verify(final);
      if (last === "handoff") {
        expect(after).not.toHaveBeenCalled();
        await handoff();
      }
      if (last === "recheck after reopen") {
        await reopen(id, final.comment);
        await handoff();
        expect(after).toHaveBeenCalledOnce();
        expect((await verify(final)).results).toMatchObject([{ outcome: "conflict" }]);
        ({ fetchedAt } = await agent("get_round"));
        expect((await verify(final)).results).toMatchObject([{ outcome: "done" }]);
      }
    }
    expect((await verify(final)).results).toMatchObject([{ outcome: "already_done" }]);
    await handoff();
  } finally {
    vi.mocked(hasSession).mockResolvedValue(false);
  }
  expect(after).toHaveBeenCalledTimes(legacy ? 1 : 2);
  expect(slack).not.toHaveBeenCalled();
  await deliver(0);
  if (!legacy) await deliver(1);
  const posts = slack.mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
  const completed = posts.filter(post => post.text.startsWith("QA verified and handoff complete"));
  const actor = legacy ? "Handoff confirmer was not recorded." : "Handoff confirmed by alex.";
  const context = [project, "Round 1", ...(ticket ? [ticket] : []), branch].join(" · ");
  const summary = `QA verified and handoff complete\n${context}\n${actor}\nQA Studio MCP checked off 2 of 2 comments.`;
  const link = `${dashboard}/dashboard/${project}/${ticket ?? branch.replace("/", "-")}?round=${id}`;
  expect(completed).toMatchObject([{
    text: `${summary}\nOpen round: ${link}`,
    blocks: [
      { type: "section", text: { type: "plain_text", text: summary } },
      { type: "context", elements: [{ type: "mrkdwn", text: `<${link}|Open round>` }] },
    ],
  }]);
  if (last === "verification") {
    expect(posts[0].text).toContain("Handoff confirmed by alex.\nQA Studio MCP checked off 1 of 2 comments.");
  }
});

it("routes an expanded retry to its owning rounds and only announces new comments", async () => {
  const { project, sent, submit } = await roundRequests("&receipts=by-comment");
  const [a, b] = widgetExport({ project, comments: ["A", "B"] }).batch.annotations;
  const [c] = sent.batch.annotations;
  sent.batch.annotations = [a, b];
  const first = await (await submit()).json();
  sent.batch.annotations = [c, b, a];
  const expanded = await submit();
  expect(expanded.status).toBe(201);
  const next = await expanded.json();
  const owners = { [a.id]: first.id, [b.id]: first.id, [c.id]: next.id };
  expect(next.rounds).toEqual(owners);
  expect((await roundComments(next.id)).map(item => item.id)).toEqual([c.id]);
  sent.batch.annotations.reverse();
  const retry = await submit();
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual(next);
  expect(after).toHaveBeenCalledTimes(2);
  const slack = mockSlack().mockResolvedValue(new Response("ok"));
  await deliver();
  expect(JSON.parse(String(slack.mock.calls[0][1]?.body)).text).toContain(
    `1 comment\nSubmitted by Sam Reviewer · PR #1544\n\n• Medium · #1 ${c.comment}\nOpen round:`,
  );
  const image = { type: "image/png", bytes: pngBytes };
  expect(await attachImage({ project, origin: preview, round: owners[a.id], comment: a.id }, reviewer, image)).toBe(true);
  await database()`UPDATE qa_rounds SET created_at=now() - interval '25 hours' WHERE id=${first.id}`;
  expect(await attachImage({ project, origin: preview, round: first.id, comment: a.id }, reviewer, image)).toBe(false);
  expect(await attachImage({ project, origin: preview, round: owners[c.id], comment: c.id }, reviewer, image)).toBe(true);
  expect((await roundExport(next.id))?.feedback).not.toHaveProperty("retryRoot");
  const [d] = widgetExport({ project }).batch.annotations;
  sent.batch.annotations.push(d);
  const third = await (await submit()).json();
  expect(third.rounds).toEqual({ ...owners, [d.id]: third.id });
  expect((await roundComments(third.id)).map(item => item.id)).toEqual([d.id]);
});

it("keeps legacy batches, other reviewers, and ambiguous or edited snapshots intact", async () => {
  const { project, from } = fresh();
  const file = widgetExport({ project, comments: ["A", "B", "C", "D"] });
  const [a, b, c, d] = file.batch.annotations;
  const send = (annotations: typeof file.batch.annotations, byComment = true, as = reviewer) =>
    receiveRound({ ...file, batch: { ...file.batch, annotations } }, { ...from, byComment }, as, noPulls);
  await send([a, b]);
  expect(await send([a, b, c], true, { ...reviewer, email: "other@example.com" })).toMatchObject({ status: "created", comments: 3 });
  expect(await send([a, { ...b, repeatAsk: true }, d])).toMatchObject({ status: "created", comments: 3 });
  expect(await send([a, b, c], false)).toMatchObject({ status: "created", comments: 3 });
  const overlap = await send([a, b, c, d]);
  expect(overlap).toMatchObject({ status: "created", comments: 4 });
  expect(overlap).not.toHaveProperty("rounds");
  expect(await send([d, c, b, a])).toMatchObject({ status: "duplicate", id: overlap!.id });
});

it("keeps independently submitted rounds together when sent as a new batch", async () => {
  const { project, from } = fresh();
  const file = widgetExport({ project, comments: ["A", "B", "C"] });
  const [a, b, c] = file.batch.annotations;
  const send = (annotations: typeof file.batch.annotations) =>
    receiveRound({ ...file, batch: { ...file.batch, annotations } }, { ...from, byComment: true }, reviewer, noPulls);
  await send([a]);
  await send([b]);
  expect(await send([a, b])).toMatchObject({ status: "created", comments: 2 });
  expect(await send([a, b, c])).toMatchObject({ status: "created", comments: 3 });
});

it("requires an identified reviewer to infer an expanded retry", async () => {
  const { project, from } = fresh();
  const file = widgetExport({ project, comments: ["A", "B"] });
  const [a, b] = file.batch.annotations;
  const send = (annotations: typeof file.batch.annotations) =>
    receiveRound({ ...file, batch: { ...file.batch, annotations } }, { ...from, byComment: true }, { name: null, email: null }, noPulls);
  const first = await send([a]);
  expect(await send([a, b])).toMatchObject({ status: "created", comments: 2 });
  expect(await send([a])).toMatchObject({ status: "duplicate", id: first!.id });
});

it("rejects a batch with two versions of the same comment ID", async () => {
  const { project, from } = fresh();
  const file = widgetExport({ project });
  const [original] = file.batch.annotations;
  await receiveRound(file, from, reviewer, noPulls);
  file.batch.annotations.unshift({ ...original, comment: "A different edit" });
  expect(await receiveRound(file, { ...from, byComment: true }, reviewer, noPulls)).toBeNull();
  expect(await listRounds(project)).toHaveLength(1);
});

it("posts once for a saved round and accepts its image separately", async () => {
  const { project, sent, post, signedIn, submit } = await roundRequests();
  const slack = mockSlack().mockResolvedValueOnce(new Response("ok"));

  expect((await post({ Origin: "https://evil.example", "Content-Type": "application/json" })).status).toBe(403);
  expect((await post({ Origin: preview, "Content-Type": "application/json" })).status).toBe(401);
  expect((await post({ ...signedIn, "Content-Type": "text/plain" })).status).toBe(415);
  expect((await post({ ...signedIn, "Content-Type": "application/json" }, "{")).status).toBe(400);
  expect((await post({ ...signedIn, "Content-Type": "application/json" }, "{}")).status).toBe(400);
  vi.spyOn(database(), "begin").mockRejectedValueOnce(new Error("save failed"));
  expect((await submit()).status).toBe(503);
  expect(after).not.toHaveBeenCalled();

  const created = await submit();
  expect(created.status).toBe(201);
  expect(created.headers.get("Access-Control-Allow-Origin")).toBe(preview);
  const receipt = await created.json();
  const { id } = receipt;
  expect(receipt).toEqual({ id: expect.stringMatching(/^[0-9a-f]{64}$/), comments: 1 });
  expect(after).toHaveBeenCalledTimes(1);
  expect(slack).not.toHaveBeenCalled();
  sent.project.previewUrl = preview + "/another-page";
  sent.project.commit = "a".repeat(40);
  sent.project.deploy = "next-deploy";
  const again = await submit();
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual(receipt);
  const [saved] = (await listRounds(project)).filter((round) => round.id === id);
  expect(saved).toMatchObject({ session: "1544", count: 1 });
  await deliver();
  expect(slack).toHaveBeenCalledTimes(1);
  const [destination, request] = slack.mock.calls[0];
  expect(destination).toBe(webhook);
  expect(request).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
  const text = `QA round submitted\n${project} · Round ${saved.number} · 1 comment\nSubmitted by Sam Reviewer · PR #1544\n\n• Medium · #1 ${sent.batch.annotations[0].comment}`;
  const link = `${dashboard}/dashboard/${project}/1544?round=${id}`;
  expect(JSON.parse(String(request?.body))).toEqual({
    text: `${text}\nOpen round: ${link}`,
    mrkdwn: false,
    blocks: [
      { type: "section", text: { type: "plain_text", text } },
      { type: "context", elements: [{ type: "mrkdwn", text: `<${link}|Open round>` }] },
    ],
    unfurl_links: false,
    unfurl_media: false,
  });

  const comment = sent.batch.annotations[0].id;
  const put = (headers: Record<string, string>, round = id, note = comment) =>
    sendImage(new Request(`https://qa.example/api/qa-submissions/${round}/images/${note}?project=${encodeURIComponent(project)}`, { method: "PUT", headers, body: pngBytes }), {
      params: Promise.resolve({ round, comment: note }),
    });
  expect((await put({ Origin: preview, "Content-Type": "image/png" })).status).toBe(401);
  expect((await put({ ...signedIn, "Content-Type": "image/gif" })).status).toBe(415);
  expect((await put({ ...signedIn, "Content-Type": "image/png" }, "0".repeat(64))).status).toBe(404);
  expect((await put({ ...signedIn, "Content-Type": "image/png" }, id, "-".repeat(36))).status).toBe(404);
  const tooLarge = await sendImage(
    new Request(`https://qa.example/api/qa-submissions/${id}/images/${comment}?project=${encodeURIComponent(project)}`, { method: "PUT", headers: { ...signedIn, "Content-Type": "image/png" }, body: Buffer.alloc(2_000_001) }),
    { params: Promise.resolve({ round: id, comment }) },
  );
  expect(tooLarge.status).toBe(413);
  expect((await put({ ...signedIn, "Content-Type": "image/png" })).status).toBe(204);
  expect((await roundComments(id))[0].image).toBe(true);
  expect(after).toHaveBeenCalledTimes(1);
});

it("keeps the latest icon from a project's preview, once the project has a round", async () => {
  const { project, signedIn, submit } = await roundRequests();
  const source = "s".repeat(43);
  const put = (headers: Record<string, string>, body: Buffer = pngBytes, query = `&source=${source}`) =>
    sendIcon(new Request(`https://qa.example/api/qa-submissions/icon?project=${encodeURIComponent(project)}${query}`, { method: "PUT", headers, body: new Uint8Array(body) }));
  const png = { ...signedIn, "Content-Type": "image/png" };
  const icon = async () => (await database()<{ icon: Buffer | null; icon_source: string | null }[]>`
    SELECT icon, icon_source FROM qa_projects WHERE id=${project}`)[0];
  await removeFromDashboard({ kind: "project", project });

  expect((await put({ Origin: "https://evil.example", "Content-Type": "image/png" })).status).toBe(403);
  expect((await put({ Origin: preview, "Content-Type": "image/png" })).status).toBe(401);
  expect((await put({ ...signedIn, "Content-Type": "image/svg+xml" }, Buffer.from("<svg/>"))).status).toBe(415);
  expect((await put(png, pngBytes, "&source=short")).status).toBe(400);
  expect((await put(png, Buffer.from("<svg onload=alert(1)/>"))).status).toBe(400);
  expect((await put(png, Buffer.concat([pngBytes, Buffer.alloc(100_000)]))).status).toBe(413);
  // No round yet, so the icon can't put a project on the dashboard.
  expect((await put(png)).status).toBe(404);
  expect(await icon()).toBeUndefined();

  expect((await submit()).status).toBe(201);
  expect(await listProjects()).toContainEqual({ id: project, hasIcon: false, iconSource: null });
  const saved = await put(png);
  expect(saved.status).toBe(204);
  expect(saved.headers.get("Access-Control-Allow-Origin")).toBe(preview);
  expect(await icon()).toEqual({ icon: pngBytes, icon_source: source });
  expect(await listProjects()).toContainEqual({ id: project, hasIcon: true, iconSource: source });
  expect((await readIcon(new Request(`https://qa.example/dashboard/icon?project=${encodeURIComponent(project)}`))).status).toBe(401);
  const next = "n".repeat(43);
  expect((await put(png, pngBytes, `&source=${next}`)).status).toBe(204);
  expect((await icon()).icon_source).toBe(next);
});

it("includes the ticket and the five highest-priority comment excerpts", async () => {
  const { sent, submit } = await roundRequests();
  const slack = mockSlack().mockResolvedValue(new Response("ok"));
  sent.project.branch = "jakef/grow-191-contact-form";
  sent.batch.annotations = widgetExport({ comments: [
    "Move the logo.", "Fix the link. This sentence is detail.", "Tighten the heading.",
    "Change the label.", "Close the gap.", "🍊".repeat(122),
  ] }).batch.annotations;
  sent.batch.annotations[0].priority = "low";
  sent.batch.annotations[1].priority = "high";
  sent.batch.annotations[5].priority = "high";
  expect((await submit()).status).toBe(201);
  await deliver();
  const { blocks } = JSON.parse(String(slack.mock.calls[0][1]?.body));
  expect(blocks[0].text.text.split("\n").slice(2)).toEqual([
    "Submitted by Sam Reviewer · GROW-191 · PR #1544",
    "",
    "• High · #2 Fix the link.",
    `• High · #6 ${"🍊".repeat(119)}…`,
    "• Medium · #3 Tighten the heading.",
    "• Medium · #4 Change the label.",
    "• Medium · #5 Close the gap.",
    "…and 1 more comment",
  ]);
});

it.each([
  { condition: "Slack rejects the post", reply: async () => new Response(webhook, { status: 500 }), details: { status: 500 } },
  { condition: "the request fails", reply: async () => { throw new Error(webhook); }, details: { reason: "request" } },
])("keeps the round saved and logs safely when $condition", async ({ reply, details }) => {
  const { project, submit } = await roundRequests();
  const slack = mockSlack().mockImplementationOnce(reply);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  const result = await submit();
  expect(result.status).toBe(201);
  const { id } = await result.json();
  await deliver();
  expect(await listRounds(project)).toContainEqual(expect.objectContaining({ id }));
  expect(warn).toHaveBeenCalledExactlyOnceWith("QA Studio Slack delivery failed", { round: id, ...details });
  expect(slack).toHaveBeenCalledTimes(1);
});

it("saves the round with Slack disabled when the webhook is missing", async () => {
  const { project, submit } = await roundRequests();
  const slack = mockSlack();
  vi.stubEnv("QA_SLACK_WEBHOOK_URL", "");

  const result = await submit();
  expect(result.status).toBe(201);
  await deliver();
  const { id } = await result.json();
  expect(await listRounds(project)).toContainEqual(expect.objectContaining({ id }));
  expect(slack).not.toHaveBeenCalled();
});

it("keeps the round saved when the notification cannot be scheduled", async () => {
  const { project, submit } = await roundRequests();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(after).mockImplementationOnce(() => { throw new Error(webhook); });

  const result = await submit();
  expect(result.status).toBe(201);
  const { id } = await result.json();
  expect(await listRounds(project)).toContainEqual(expect.objectContaining({ id }));
  expect(warn).toHaveBeenCalledExactlyOnceWith("QA Studio could not schedule Slack delivery", { round: id });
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
