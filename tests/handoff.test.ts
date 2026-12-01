import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  query: vi.fn(),
  refresh: vi.fn(),
  round: vi.fn(),
}));
vi.mock("../src/server/auth", () => ({ hasSession: mocks.session }));
vi.mock("../src/server/database", () => ({ database: () => mocks.query }));
vi.mock("../src/server/dashboard", () => ({ roundExport: mocks.round }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.refresh }));
import { handoffText, markHandedOff } from "../src/app/dashboard/actions";
beforeEach(() => vi.clearAllMocks());
it("requires sign-in before changing a round", async () => {
  mocks.session.mockResolvedValue(false);
  await expect(markHandedOff("test")).rejects.toThrow();
  expect(mocks.query).not.toHaveBeenCalled();
});
it("refreshes review counts after recording a handoff", async () => {
  mocks.session.mockResolvedValue(true);
  await markHandedOff("test");
  expect(mocks.query).toHaveBeenCalledOnce();
  expect(mocks.refresh).toHaveBeenCalledWith("/dashboard", "layout");
});

it("checks the session before reading an export", async () => {
  mocks.session.mockResolvedValue(false);
  await expect(handoffText("round", "JSON")).rejects.toThrow("Sign in");
  expect(mocks.round).not.toHaveBeenCalled();
});

it("copies the same export with or without the agent instructions", async () => {
  mocks.session.mockResolvedValue(true);
  const feedback = {
    project: { previewUrl: "https://example.test" },
    batch: { annotations: [{ screenshot: "data:image/png;base64,YQ==" }] },
  };
  mocks.round.mockResolvedValue({ project: "org/site", ref: "42", session: "42", number: 2, feedback });
  const json = JSON.stringify(feedback, null, 2);
  expect(await handoffText("round", "JSON")).toBe(json);
  const prompt = await handoffText("round", "Prompt");
  expect(prompt).toContain("PR #42 in org/site, round 2");
  expect(prompt.split("\n\n")).toEqual([expect.any(String), json]);
  expect(mocks.query).not.toHaveBeenCalled();
});
