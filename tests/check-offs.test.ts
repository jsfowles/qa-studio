import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { GET as readImage } from "@/app/dashboard/image/[round]/[comment]/route";
import { reopenComment } from "@/server/check-offs";
import { database } from "@/server/database";
import { handoffPrompt, roundComments, roundPreview } from "@/server/dashboard";
import { receiveRound } from "@/server/round-intake";
import { roundPrompt } from "@/widget/round-prompt";
import { pngImage, preview, widgetExport } from "./support/export";
import { startTestDatabase } from "./support/postgres";

const token = "agent-token-0123456789abcdef0123456789";
const project = "mangomint/mt-www";
const noPulls = { forCommit: async () => null, forBranch: async () => null, details: async () => null };

const send = (body: unknown, bearer: string | null = token) =>
  POST(
    new Request("https://qa.example/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
const rpc = async (method: string, params?: unknown) =>
  (await (await send({ jsonrpc: "2.0", id: 1, method, params })).json()).result;
const call = async (name: string, input: unknown) => {
  const { content, isError } = await rpc("tools/call", { name, arguments: input });
  return isError ? { error: content[0].text as string } : JSON.parse(content[0].text);
};

// A round of three comments, each test on its own branch so sessions don't mix.
const sendRound = async () => {
  const sent = widgetExport({ branch: `jakef/${randomUUID()}`, comments: ["Logo is blurry.", "Hover is missing on tablet.", "Photo is cropped."] });
  const receipt = await receiveRound(sent, { project, origin: preview }, { name: "Sam Reviewer", email: null }, noPulls);
  const fetched = await call("get_round", { round: receipt!.id });
  return { round: receipt!.id as string, fetched, ids: fetched.comments.map((item: { id: string }) => item.id) as string[] };
};
const pass = (comment: string, extra = {}) => ({
  comment,
  url: `${preview}/pricing/`,
  viewport: { width: 834, height: 1112 },
  interaction: "Hovered the card.",
  result: "The card lifts and the shadow deepens.",
  ...extra,
});
const states = async (round: string) => (await roundComments(round)).map((item) => (item.done ? "done" : "open"));

let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.QA_AGENT_TOKEN = token;
  stop = await startTestDatabase();
});
afterAll(() => stop());

it("answers only requests that carry the agent token", async () => {
  expect((await send({ jsonrpc: "2.0", id: 1, method: "ping" }, null)).status).toBe(401);
  expect((await send({ jsonrpc: "2.0", id: 1, method: "ping" }, "wrong-token")).status).toBe(401);
  expect((await send({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);
  // A token too short to be a secret switches the tools off, even for a caller who knows it.
  process.env.QA_AGENT_TOKEN = "short";
  expect((await send({ jsonrpc: "2.0", id: 1, method: "ping" }, "short")).status).toBe(401);
  process.env.QA_AGENT_TOKEN = token;
});

it("turns away a body that is not a request", async () => {
  expect((await send(5)).status).toBe(400);
  expect((await send([])).status).toBe(400);
});

it("introduces itself and lists the two tools", async () => {
  expect(await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} })).toMatchObject({
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
  });
  expect((await send({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
  const { tools } = await rpc("tools/list");
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual(["get_round", "check_off_comments"]);
  expect(tools[0].inputSchema.required).toEqual(["round"]);
  expect(tools[0].inputSchema.properties.comment).toMatchObject({ format: "uuid" });
  expect(tools[1].inputSchema.required).toEqual(["round", "fetchedAt", "checkOffs"]);
  expect(tools[1].inputSchema.properties).not.toHaveProperty("comment");
});

it("reads a round with every comment open", async () => {
  const { round, fetched } = await sendRound();
  expect(fetched.round).toMatchObject({ id: round, project, number: 1 });
  expect(fetched.comments.map((item: { n: number; state: string; comment: string }) => [item.n, item.state, item.comment])).toEqual([
    [1, "open", "Logo is blurry."],
    [2, "open", "Hover is missing on tablet."],
    [3, "open", "Photo is cropped."],
  ]);
  expect(fetched).not.toHaveProperty("preview");
  expect(fetched.comments[0]).not.toHaveProperty("previewEvidence");
  expect(await call("get_round", { round: "missing" })).toEqual({ error: "Round not found." });
});

it("shares saved evidence for one comment with the dashboard hand-off", async () => {
  vi.stubEnv("QA_GOOGLE_CLIENT_ID", "test-client");
  vi.stubEnv("QA_GOOGLE_DOMAIN", "example.com");
  vi.stubEnv("QA_SESSION_SECRET", "0123456789abcdef0123456789abcdef");
  onTestFinished(() => { vi.unstubAllEnvs(); });

  const branch = `jakef/${randomUUID()}`;
  const sent = widgetExport({ branch, comments: ["Another comment.", "Match this reference."] });
  sent.project.commit = "abcdef1";
  const item = sent.batch.annotations[1];
  const comment = item.id;
  const points = [{ x: 12, y: 18 }, { x: 50, y: 60 }];
  item.capture.rect.x = 12.345;
  item.capture.viewport.scrollY = 225;
  item.targets = { breakpoints: ["desktop"], min: 1200, max: 1300 };
  item.marks = [{ id: randomUUID(), kind: "arrow", color: "blue", points }];
  item.video = "https://example.com/recording";
  item.screenshot = pngImage;
  item.imageType = "upload";

  const { id: round } = (await receiveRound(sent, { project, origin: preview }, { name: "Sam Reviewer", email: null }, noPulls))!;
  await database()`UPDATE qa_comments SET position=position * 2 + 1 WHERE round_id=${round}`;
  const check = pass(comment);
  const db = database();
  await db`UPDATE qa_comments SET reopened_at=now(), check_off=${db.json(check)} WHERE round_id=${round} AND id=${comment}`;
  const full = await call("get_round", { round });
  const selected = await call("get_round", { round, comment });
  const dashboard = await handoffPrompt((await roundPreview(round, comment))!, "https://qa.example");
  const data = JSON.parse(dashboard.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);

  expect(selected.round).toEqual(full.round);
  expect(selected.preview).toEqual(data.preview);
  expect(selected.preview).toMatchObject({ branch, commit: "abcdef1" });
  expect(data.comments).toMatchObject([{ number: 2, id: comment, reviewerText: item.comment }]);
  expect(selected.comments).toHaveLength(1);
  const { previewEvidence, dashboardUrl, previousCheckOffs, ...summary } = selected.comments[0];
  expect(dashboardUrl).toBe(`https://qa.example/dashboard/${project}/${encodeURIComponent((await roundPreview(round))!.session)}?round=${round}#comment-${comment}`);
  expect(previousCheckOffs).toEqual(data.previousCheckOffs[comment]);
  expect(previousCheckOffs).toMatchObject([{ match: "same-comment", reopened: true, checkOff: check }]);
  const { image, ...dashboardEvidence } = data.comments[0].previewEvidence;
  expect(summary).toEqual(full.comments[1]);
  expect(previewEvidence).toEqual({ ...dashboardEvidence, image: { available: true, kind: image.kind } });
  expect(previewEvidence).toMatchObject({
    selector: "#hero", elementBox: { x: 12.35 }, viewport: { scrollY: 225 }, appliesTo: "Desktop · 1200-1300px",
    marks: [{ kind: "arrow", endpoints: points }], recording: item.video,
    image: { available: true, kind: "upload" },
  });
  expect(image.location).toContain(`https://qa.example/dashboard/image/${round}/${comment}?pass=`);
  const screenshot = await readImage(new Request(image.location), { params: Promise.resolve({ round, comment }) });
  expect(screenshot.status).toBe(200);
  expect(Buffer.from(await screenshot.arrayBuffer())).toEqual(Buffer.from(pngImage.split(",")[1], "base64"));

  const noImage = await call("get_round", { round, comment: full.comments[0].id });
  expect(noImage.comments[0].previewEvidence).not.toHaveProperty("image");
  const other = await sendRound();
  expect(await call("get_round", { round: other.round, comment })).toEqual({ error: "Comment not found." });
  expect(await call("get_round", { round, comment: "wrong" })).toEqual({ error: expect.stringContaining("comment") });
});

it("names the stored round in the prompt a developer pastes", async () => {
  const { round } = await sendRound();
  const prompt = await handoffPrompt((await roundPreview(round))!, "https://qa.example");
  expect(prompt).toContain(`call \`get_round\` and \`check_off_comments\` with round id ${round}.`);
  expect(prompt).toContain("verify the full fix commit, file path, and line in Git and send them in `source`");
  expect(roundPrompt((await roundPreview(round))!.feedback)).not.toContain("check_off_comments");
});

it("marks the checked comment done, keeps its evidence and leaves the others open", async () => {
  const { round, fetched, ids } = await sendRound();
  const { results } = await call("check_off_comments", { round, fetchedAt: fetched.fetchedAt, checkOffs: [pass(ids[1])] });
  expect(results).toEqual([{ comment: ids[1], outcome: "done", doneAt: expect.any(String) }]);
  expect(await states(round)).toEqual(["open", "done", "open"]);
  expect((await roundComments(round))[1].checkOff).toEqual({
    url: `${preview}/pricing/`,
    viewport: { width: 834, height: 1112 },
    interaction: "Hovered the card.",
    result: "The card lifts and the shadow deepens.",
  });
});

it("keeps a verified file and line pinned to the fix commit", async () => {
  const { round, fetched, ids } = await sendRound();
  const commit = "a".repeat(40);
  const source = { commit: "b".repeat(40), path: "src/Feature #1.tsx", line: 29 };
  const { results } = await call("check_off_comments", {
    round,
    fetchedAt: fetched.fetchedAt,
    checkOffs: [pass(ids[1], { commit, source })],
  });
  expect(results[0].outcome).toBe("done");
  expect((await roundComments(round))[1].checkOff).toMatchObject({ commit, source });
  expect((await call("get_round", { round })).comments[1].checkOff).toMatchObject({ commit, source });
});

it("changes nothing when the same check-offs are sent again", async () => {
  const { round, fetched, ids } = await sendRound();
  const submission = { round, fetchedAt: fetched.fetchedAt, checkOffs: [pass(ids[1])] };
  const first = await call("check_off_comments", submission);
  const saved = await database()`SELECT done_at, check_off FROM qa_comments WHERE round_id=${round} AND id=${ids[1]}`;
  const again = await call("check_off_comments", { ...submission, checkOffs: [pass(ids[1], { result: "A different note." })] });
  expect(again.results).toEqual([
    { comment: ids[1], outcome: "already_done", doneAt: first.results[0].doneAt, checkOff: saved[0].check_off },
  ]);
  expect(await database()`SELECT done_at, check_off FROM qa_comments WHERE round_id=${round} AND id=${ids[1]}`).toEqual(saved);
});

it("adds missing source links in a batch and preserves the original check-offs", async () => {
  const { round, fetched, ids } = await sendRound();
  const commit = "a".repeat(40);
  const source = { commit: "b".repeat(40), path: "src/Feature.tsx", line: 29 };
  const evidence = [pass(ids[0], { commit }), pass(ids[1])];
  const first = await call("check_off_comments", { round, fetchedAt: fetched.fetchedAt, checkOffs: evidence });
  const fresh = await call("get_round", { round });
  const links = [source, { ...source, line: 40 }];
  const submission = {
    round,
    fetchedAt: fresh.fetchedAt,
    checkOffs: evidence.map((checkOff, index) => ({ ...checkOff, source: links[index], result: "New note." })),
  };
  const { results } = await call("check_off_comments", submission);
  expect(results).toEqual(evidence.map(({ comment, ...saved }, index) => ({
    comment, outcome: "already_done", doneAt: first.results[index].doneAt,
    checkOff: { ...saved, source: links[index] },
  })));
  const retry = await call("check_off_comments", {
    ...submission, checkOffs: submission.checkOffs.map((item) => ({ ...item, source: { ...source, line: 99 } })),
  });
  expect(retry.results).toEqual(results);
  expect(await states(round)).toEqual(["done", "done", "open"]);
});

it("leaves source alone for a stale check-off or evidence from a different preview commit", async () => {
  const { round, fetched, ids } = await sendRound();
  const commit = "a".repeat(40);
  const source = { commit, path: "src/Feature.tsx", line: 29 };
  await call("check_off_comments", { round, fetchedAt: fetched.fetchedAt, checkOffs: [pass(ids[0], { commit })] });
  const stale = await call("get_round", { round });
  await reopenComment(round, ids[0]);
  // The fixture clock has millisecond precision. Wait for a read strictly after the reopen.
  const [reopened] = await database()`SELECT reopened_at FROM qa_comments WHERE round_id=${round} AND id=${ids[0]}`;
  const fresh = await vi.waitFor(async () => {
    const result = await call("get_round", { round });
    expect(Date.parse(result.fetchedAt)).toBeGreaterThan(reopened.reopened_at.getTime());
    return result;
  }, { interval: 2 });
  const checked = await call("check_off_comments", { round, fetchedAt: fresh.fetchedAt, checkOffs: [pass(ids[0], { commit })] });
  expect(checked.results[0].outcome).toBe("done");
  const latest = await call("get_round", { round });
  // The test database can report the same millisecond for consecutive requests.
  const staleAt = new Date(Date.parse(stale.fetchedAt) - 1).toISOString();
  for (const [fetchedAt, added] of [[staleAt, { commit, source }], [latest.fetchedAt, { commit: "b".repeat(40), source }]] as const) {
    const { results } = await call("check_off_comments", {
      round, fetchedAt, checkOffs: [pass(ids[0], added)],
    });
    expect(results[0]).toMatchObject({ outcome: "already_done", checkOff: latest.comments[0].checkOff });
    expect(results[0].checkOff).not.toHaveProperty("source");
  }
  expect((await call("get_round", { round })).comments[0]).toEqual(latest.comments[0]);
});

it("refuses a pass seen anywhere but a preview of the project", async () => {
  const { round, fetched, ids } = await sendRound();
  const { results } = await call("check_off_comments", {
    round,
    fetchedAt: fetched.fetchedAt,
    checkOffs: [pass(ids[0], { url: "https://www.mangomint.com/pricing/" }), pass(ids[1]), pass(randomUUID())],
  });
  expect(results.map((item: { outcome: string }) => item.outcome)).toEqual(["rejected", "done", "not_found"]);
  expect(await states(round)).toEqual(["open", "done", "open"]);
});

it("refuses evidence that is incomplete", async () => {
  const { round, fetched, ids } = await sendRound();
  const { error } = await call("check_off_comments", { round, fetchedAt: fetched.fetchedAt, checkOffs: [pass(ids[1], { result: " " })] });
  expect(error).toContain("result");
  expect(await states(round)).toEqual(["open", "open", "open"]);
});

it.each([0, 1])("keeps a comment open when a reviewer reopens it %i ms after the fetch", async (elapsed) => {
  // PGlite uses the JavaScript clock. Exercise both a tied timestamp and a later reopen.
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { round, fetched, ids } = await sendRound();
  await call("check_off_comments", { round, fetchedAt: fetched.fetchedAt, checkOffs: [pass(ids[1])] });
  const stale = await call("get_round", { round });
  vi.setSystemTime(Date.now() + elapsed);
  expect(await reopenComment(round, ids[1])).toBe(true);
  expect(await reopenComment(round, ids[0])).toBe(false);

  const { results } = await call("check_off_comments", { round, fetchedAt: stale.fetchedAt, checkOffs: [pass(ids[1])] });
  const reopenedAt = new Date(Date.parse(stale.fetchedAt) + elapsed).toISOString();
  expect(results).toEqual([{ comment: ids[1], outcome: "conflict", reason: expect.any(String), reopenedAt }]);
  expect(await states(round)).toEqual(["open", "open", "open"]);

  const ahead = new Date(Date.now() + 60_000).toISOString();
  expect(await call("check_off_comments", { round, fetchedAt: ahead, checkOffs: [pass(ids[1])] })).toEqual({
    error: expect.stringContaining("future"),
  });
  expect(await states(round)).toEqual(["open", "open", "open"]);

  // Having read the round again, the agent knows it was reopened and may check it off afresh.
  vi.setSystemTime(Date.now() + 1);
  const fresh = await call("get_round", { round, comment: ids[1] });
  expect(fresh.comments[0]).toMatchObject({ id: ids[1], n: 2, state: "open", reopenedAt: expect.any(String), checkOff: { result: expect.any(String) } });
  const retry = await call("check_off_comments", { round, fetchedAt: fresh.fetchedAt, checkOffs: [pass(ids[1])] });
  expect(retry.results[0].outcome).toBe("done");
});
