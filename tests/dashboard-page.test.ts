import { beforeEach, expect, it, vi } from "vitest";
import type { Round } from "../src/server/dashboard";

const mocks = vi.hoisted(() => ({ sessionUser: vi.fn(), listProjects: vi.fn(), listRounds: vi.fn(), roundComments: vi.fn() }));
vi.mock("../src/server/auth", () => ({ sessionUser: mocks.sessionUser }));
vi.mock("../src/server/dashboard", async (original) => ({
  ...(await original<typeof import("../src/server/dashboard")>()),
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

import Dashboard from "../src/app/dashboard/[[...path]]/page";

const project = "mangomint/mt-www";
const round: Round = {
  id: "a".repeat(64),
  number: 1,
  project,
  ref: "1544",
  session: "GROW-130",
  branch: "jakef/grow-130-cards",
  created: "2026-11-30 12:00:00+00",
  handed: false,
  reviewer: "Sam Reviewer",
  title: "mt-www feedback",
  count: 1,
  pr_title: "Add comparison cards",
  merged: null,
  open: [{ priority: "medium", comment: "Make this heading larger." }],
};
const open = (path: string[], search: Record<string, string> = {}) =>
  Dashboard({ params: Promise.resolve({ path }), searchParams: Promise.resolve(search) } as Parameters<typeof Dashboard>[0]);

beforeEach(() => {
  mocks.sessionUser.mockResolvedValue({ expires: 0, name: "Sam Reviewer", email: "sam@example.com" });
  mocks.listProjects.mockResolvedValue([{ id: project }]);
  mocks.listRounds.mockResolvedValue([round]);
  mocks.roundComments.mockResolvedValue([]);
});

// Each screen is one path through the same page; none may fail before it renders.
it("builds every dashboard screen for a signed-in reviewer", async () => {
  await expect(open([])).resolves.toBeTruthy();
  await expect(open(project.split("/"))).resolves.toBeTruthy();
  await expect(open([...project.split("/"), "GROW-130"])).resolves.toBeTruthy();

  mocks.listRounds.mockResolvedValue([]);
  await expect(open([])).resolves.toBeTruthy();
  await expect(open(project.split("/"))).resolves.toBeTruthy();
});

it("answers not found for a session that does not exist", async () => {
  await expect(open([...project.split("/"), "GROW-999"])).rejects.toThrow("notFound");
});

it("sends a signed-out visitor to sign in", async () => {
  mocks.sessionUser.mockResolvedValue(null);
  await expect(open([])).rejects.toThrow("redirect:/sign-in");
});
