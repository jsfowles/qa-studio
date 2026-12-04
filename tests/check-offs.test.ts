import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { reopenComment } from "@/server/check-offs";
import { database } from "@/server/database";
import { handoffPrompt, roundComments, roundPreview } from "@/server/dashboard";
import { receiveRound } from "@/server/round-intake";
import { roundPrompt } from "@/widget/round-prompt";
import { preview, widgetExport } from "./support/export";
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
  expect(tools[1].inputSchema.required).toEqual(["round", "fetchedAt", "checkOffs"]);
});

it("reads a round with every comment open", async () => {
  const { round, fetched } = await sendRound();
  expect(fetched.round).toMatchObject({ id: round, project, number: 1 });
  expect(fetched.comments.map((item: { n: number; state: string; comment: string }) => [item.n, item.state, item.comment])).toEqual([
    [1, "open", "Logo is blurry."],
    [2, "open", "Hover is missing on tablet."],
    [3, "open", "Photo is cropped."],
  ]);
  expect(await call("get_round", { round: "missing" })).toEqual({ error: "Round not found." });
});

it("names the stored round in the prompt a developer pastes", async () => {
  const { round } = await sendRound();
  const prompt = await handoffPrompt((await roundPreview(round))!, "https://qa.example");
  expect(prompt).toContain(`call \`get_round\` and \`check_off_comments\` with round id ${round}.`);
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
  const fresh = await call("get_round", { round });
  expect(fresh.comments[1]).toMatchObject({ state: "open", reopenedAt: expect.any(String), checkOff: { result: expect.any(String) } });
  const retry = await call("check_off_comments", { round, fetchedAt: fresh.fetchedAt, checkOffs: [pass(ids[1])] });
  expect(retry.results[0].outcome).toBe("done");
});
