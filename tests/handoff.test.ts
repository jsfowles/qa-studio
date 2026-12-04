import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  query: vi.fn(),
  refresh: vi.fn(),
  round: vi.fn(),
  preview: vi.fn(),
  prompt: vi.fn(),
}));
vi.mock("@/server/auth", () => ({ hasSession: mocks.session, sessionUser: mocks.session }));
vi.mock("@/server/database", () => ({ database: () => ({ begin: (run: (tx: typeof mocks.query) => unknown) => run(mocks.query) }) }));
vi.mock("@/server/dashboard", () => ({ roundExport: mocks.round, roundPreview: mocks.preview, handoffPrompt: mocks.prompt }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.refresh }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ origin: "https://qa.example" }) }));
import { handoffPreview, handoffText, markHandedOff } from "@/app/dashboard/actions";
beforeEach(() => vi.clearAllMocks());
it("requires sign-in before changing a round", async () => {
  mocks.session.mockResolvedValue(false);
  await expect(markHandedOff("test")).rejects.toThrow("Sign in");
  expect(mocks.query).not.toHaveBeenCalled();
});
it("refreshes review counts if the handoff is already recorded", async () => {
  mocks.session.mockResolvedValue({ name: "Alex Handoff", email: "alex@example.com" });
  mocks.query.mockResolvedValueOnce([]);
  await markHandedOff("test");
  expect(mocks.query).toHaveBeenCalledOnce();
  expect(mocks.refresh).toHaveBeenCalledWith("/dashboard", "layout");
});

it("checks the session before reading an export", async () => {
  mocks.session.mockResolvedValue(false);
  await expect(handoffText("round", "JSON")).rejects.toThrow("Sign in");
  expect(mocks.round).not.toHaveBeenCalled();
});

it("copies the round's JSON, or the prompt by itself without loading images", async () => {
  mocks.session.mockResolvedValue(true);
  const feedback = {
    project: { previewUrl: "https://example.test" },
    batch: { annotations: [{ id: "c1", screenshot: "data:image/png;base64,YQ==" }] },
  };
  mocks.round.mockResolvedValue({ project: "org/site", ref: "42", session: "42", number: 2, feedback, imagesOmitted: false });
  expect(await handoffText("round", "JSON")).toEqual({ text: JSON.stringify(feedback, null, 2), imagesOmitted: false });

  const preview = { id: "round", project: "org/site", feedback };
  mocks.preview.mockResolvedValue(preview);
  mocks.prompt.mockResolvedValue("# QA round for site");
  expect(await handoffText("round", "Prompt")).toEqual({ text: "# QA round for site", imagesOmitted: false });
  expect(mocks.prompt).toHaveBeenCalledWith(preview, "https://qa.example");
  expect(mocks.round).toHaveBeenCalledOnce();
  expect(mocks.query).not.toHaveBeenCalled();
});

it("copies one comment's JSON or prompt when a comment is named", async () => {
  mocks.session.mockResolvedValue(true);
  const annotation = { id: "c1", screenshot: "data:image/png;base64,YQ==" };
  const feedback = { project: { previewUrl: "https://example.test" }, batch: { annotations: [annotation] } };
  mocks.round.mockResolvedValue({ project: "org/site", feedback, imagesOmitted: false });
  mocks.preview.mockResolvedValue({ id: "round", project: "org/site", feedback });
  mocks.prompt.mockResolvedValue("# QA round for site");

  expect(await handoffText("round", "JSON", "c1")).toEqual({ text: JSON.stringify(annotation, null, 2), imagesOmitted: false });
  expect(mocks.round).toHaveBeenCalledWith("round", "c1");
  await handoffText("round", "Prompt", "c1");
  expect(mocks.preview).toHaveBeenCalledWith("round", "c1");
  mocks.preview.mockClear();
  expect(await handoffPreview("round", "c1")).toEqual({ prompt: "# QA round for site", json: annotation });
  expect(mocks.preview).toHaveBeenCalledWith("round", "c1");
  mocks.round.mockResolvedValue({ feedback: { batch: { annotations: [] } } });
  await expect(handoffText("round", "JSON", "missing")).rejects.toThrow("Comment not found");
});
