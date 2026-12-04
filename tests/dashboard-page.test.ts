import { beforeEach, expect, it, vi } from "vitest";
import type { Round } from "@/server/dashboard";

const mocks = vi.hoisted(() => ({ sessionUser: vi.fn(), listProjects: vi.fn(), listRounds: vi.fn(), roundComments: vi.fn() }));
vi.mock("@/server/auth", () => ({ sessionUser: mocks.sessionUser }));
vi.mock("@/server/dashboard", async (original) => ({
  ...(await original<typeof import("@/server/dashboard")>()),
  listProjects: mocks.listProjects,
  listRounds: mocks.listRounds,
  roundComments: mocks.roundComments,
  refreshReview: vi.fn(),
  linkBranch: vi.fn(),
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));

import Dashboard from "@/app/dashboard/[[...path]]/page";

const project = "mangomint/mt-www";
const round: Round = {
  id: "a".repeat(64),
  number: 1,
  project,
  ref: "1544",
  session: "GROW-130",
  branch: "jakef/grow-130-cards",
  preview: "https://deploy-preview-1544--mangomint-www.netlify.app/",
  created: "2026-11-30 12:00:00+00",
  handed: false,
  reviewer: "Sam Reviewer",
  title: "mt-www feedback",
  count: 1,
  priorities: { high: 1, medium: 0, low: 0 },
  pr_title: "Add comparison cards",
  pr_author: "sam-dev",
  merged: null,
};
const open = (path: string[], search: Record<string, string> = {}) =>
  Dashboard({ params: Promise.resolve({ path }), searchParams: Promise.resolve(search) } as Parameters<typeof Dashboard>[0]);

beforeEach(() => {
  mocks.roundComments.mockClear();
  mocks.sessionUser.mockResolvedValue({ expires: 0, name: "Sam Reviewer", email: "sam@example.com" });
  mocks.listProjects.mockResolvedValue([{ id: project }]);
  mocks.listRounds.mockResolvedValue([round]);
  mocks.roundComments.mockResolvedValue([]);
});

// Each screen is one path through the same page; none may fail before it renders.
it("builds both dashboard screens for a signed-in reviewer", async () => {
  await expect(open([])).resolves.toBeTruthy();
  expect(mocks.roundComments).not.toHaveBeenCalled();
  await expect(open([...project.split("/"), "GROW-130"])).resolves.toBeTruthy();
  expect(mocks.listRounds).toHaveBeenLastCalledWith(project, "GROW-130");

  mocks.listRounds.mockResolvedValue([{ ...round, handed: true }]);
  await expect(open([])).resolves.toBeTruthy();
  mocks.listRounds.mockResolvedValue([]);
  await expect(open([])).resolves.toBeTruthy();
});

it("sends the old one-project address to that project's card", async () => {
  await expect(open(project.split("/"))).rejects.toThrow("redirect:/dashboard#mangomint/mt-www");
});

it("answers not found for a session that does not exist", async () => {
  mocks.listRounds.mockResolvedValue([]);
  await expect(open([...project.split("/"), "GROW-999"])).rejects.toThrow("notFound");
});

it("opens the saved ID even after a newer round arrives, and still accepts numbered links", async () => {
  const newer = { ...round, id: "b".repeat(64), number: 2 };
  mocks.listRounds.mockResolvedValue([newer, round]);
  const path = [...project.split("/"), round.session];

  await expect(open(path, { round: round.id })).resolves.toBeTruthy();
  expect(mocks.roundComments).toHaveBeenLastCalledWith(round.id);
  await expect(open(path, { round: "1" })).resolves.toBeTruthy();
  expect(mocks.roundComments).toHaveBeenLastCalledWith(round.id);
  await expect(open(path)).resolves.toBeTruthy();
  expect(mocks.roundComments).toHaveBeenLastCalledWith(newer.id);
});

it("returns not found for an exact link when another round takes its number", async () => {
  mocks.listRounds.mockResolvedValue([{ ...round, id: "b".repeat(64) }]);
  await expect(open([...project.split("/"), round.session], { round: round.id })).rejects.toThrow("notFound");
  expect(mocks.roundComments).not.toHaveBeenCalled();
});

it("sends a signed-out visitor to sign in", async () => {
  mocks.sessionUser.mockResolvedValue(null);
  await expect(open([])).rejects.toThrow("redirect:/sign-in");
});
