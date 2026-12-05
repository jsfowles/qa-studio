import { renderToStaticMarkup } from "react-dom/server";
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
  useRouter: () => ({}),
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
  openCount: 1,
  openPriorities: { high: 1, medium: 0, low: 0 },
  firstHigh: "Check the contrast.",
  pr_title: "Add comparison cards",
  pr_author: "sam-dev",
  merged: null,
};
const open = (path: string[], search: Record<string, string> = {}) =>
  Dashboard({ params: Promise.resolve({ path }), searchParams: Promise.resolve(search) } as Parameters<typeof Dashboard>[0]);

beforeEach(() => {
  mocks.roundComments.mockClear();
  mocks.sessionUser.mockResolvedValue({ expires: 0, name: "Sam Reviewer", email: "sam@example.com" });
  mocks.listProjects.mockResolvedValue([{ id: project, hasIcon: false, iconSource: null }]);
  mocks.listRounds.mockResolvedValue([round]);
  mocks.roundComments.mockResolvedValue([]);
});

// Each screen is one path through the same page; none may fail before it renders.
it("builds both dashboard screens for a signed-in reviewer", async () => {
  const review = renderToStaticMarkup(await open([]));
  expect(review).toContain("<h1>1 round to review</h1>");
  expect(review.match(/aria-hidden="true">W<\/span>/g)).toHaveLength(2);
  expect(review).toContain("<q>Check the contrast.</q>");
  expect(review).toContain(">Round 1 · Sam</span>");
  expect(review).toContain(">PR #1544</span>");
  expect(review).toContain("<code>jakef/grow-130-cards</code>");
  expect(review).toContain('aria-label="Project actions"');
  expect(review).toContain('aria-label="Account menu"');
  expect(review).not.toContain("Done <span>0</span></h3>");
  expect(mocks.roundComments).not.toHaveBeenCalled();
  await expect(open([...project.split("/"), "GROW-130"])).resolves.toBeTruthy();
  expect(mocks.listRounds).toHaveBeenLastCalledWith(project, "GROW-130");

  mocks.listRounds.mockResolvedValue([{ ...round, handed: true }]);
  const home = renderToStaticMarkup(await open([]));
  expect(home).toContain(">Done</span>");
  expect(home).toContain("Done <span>1</span></h3>");
  expect(home).not.toContain("To review <span>0</span></h3>");
  expect(home).toContain("<small>Round 1 · Sam</small>");
  expect(home).toContain(">PR #1544</span>");
  expect(home).toContain("<code>jakef/grow-130-cards</code>");
  expect(home).not.toContain("<q>");
  mocks.listRounds.mockResolvedValue([{ ...round, session: "1544" }]);
  const pullRequest = renderToStaticMarkup(await open([]));
  expect(pullRequest).toContain(">Add comparison cards</a></h4>");
  expect(pullRequest).toContain(">PR #1544</span>");
  expect(pullRequest).toContain("<code>jakef/grow-130-cards</code>");
  mocks.listRounds.mockResolvedValue([{ ...round, session: "1544", pr_title: null }]);
  expect(renderToStaticMarkup(await open([]))).toContain(">Pull request #1544</a></h4>");
  mocks.listRounds.mockResolvedValue([]);
  expect(renderToStaticMarkup(await open([]))).toContain("No rounds yet");
});

it("shows a unique icon in both tiles and uses initials for shared or missing icons", async () => {
  mocks.listProjects.mockResolvedValue([
    { id: project, hasIcon: true, iconSource: "unique" },
    { id: "mangomint/mt-app", hasIcon: true, iconSource: "shared" },
    { id: "mangomint/mt-highlights", hasIcon: true, iconSource: "shared" },
    { id: "mangomint/salon-jobs", hasIcon: false, iconSource: null },
  ]);
  const home = renderToStaticMarkup(await open([]));
  expect(home.match(/src="\/dashboard\/icon\?project=mangomint%2Fmt-www" alt=""/g)).toHaveLength(2);
  expect(home.match(/<img[^>]+src="\/dashboard\/icon\?/g)).toHaveLength(2);
  for (const initial of ["A", "H", "S"]) expect(home).toContain(`aria-hidden="true">${initial}</span>`);
});

it("uses the dashboard wording for rounds and verified comments", async () => {
  const path = [...project.split("/"), round.session];
  const viewport = { width: 1280, height: 900, scrollX: 0, scrollY: 0 };
  const capture = { url: round.preview, path: "/", element: "Button", viewport, breakpoint: { id: "desktop" } };
  mocks.roundComments.mockResolvedValue([{
    id: "comment",
    comment: "Check focus.",
    priority: "low",
    capture,
    done: round.created,
    checkOff: { url: round.preview, viewport, result: "Focus is visible.", commit: "a".repeat(40) },
  }, {
    id: "open",
    comment: "Check the contrast.",
    priority: "high",
    capture,
    done: null,
    checkOff: null,
  }]);

  const active = renderToStaticMarkup(await open(path));
  expect(active).toContain("Mark done</button>");
  expect(active).toContain("Show prompt</button>");
  expect(active).toContain('aria-label="More hand-off options"');
  expect(active).toContain('aria-label="1 high"');
  expect(active).toContain('aria-label="Show the prompt for comment 1"');
  expect(active).toContain('aria-label="Show the prompt for comment 2"');
  expect(active).toContain("1 verified</span>");
  expect(active).toContain("1 open</span>");
  expect(active).toMatch(/<article[^>]+>[^]*Check the contrast\.[^]*<details[^>]+><summary>[^]*Check focus\./);
  expect(active).toContain("Verified</span>");
  expect(active).toContain("Commit aaaaaaa</a>");

  mocks.listRounds.mockResolvedValue([{ ...round, handed: true, handedAt: round.created }]);
  const done = renderToStaticMarkup(await open(path));
  expect(done).toContain("Marked done<time");
  expect(done).toContain(">Nov 30</time>");
  expect(done).toContain("1 of 2 verified");
  expect(done).toContain("1 high still open");
  expect(done).not.toContain("Mark done</button>");
});

it("keeps the selected older round in the tabs and only loads its comments", async () => {
  const rounds = [6, 5, 4, 3, 2, 1].map((number) => ({
    ...round,
    id: String(number).repeat(64),
    number,
    handed: true,
    commit: number === 1 ? "f".repeat(40) : "a".repeat(40),
    deploy: number === 1 ? "dpl-older" : "dpl-latest",
  }));
  mocks.listRounds.mockResolvedValue(rounds);
  mocks.roundComments.mockResolvedValue([]);
  const active = renderToStaticMarkup(await open([...project.split("/"), round.session], { round: "1" }));
  expect(active).toMatch(/aria-current="page"[^>]*>[^]*?Round 1/);
  expect(active).toMatch(/id="earlier-rounds"[^>]*>[^]*\?round=3/);
  expect(active).toContain("<code>fffffff</code>");
  expect(active).toContain("<code>dpl-older</code>");
  expect(active).not.toContain("dpl-latest");
  expect(mocks.roundComments).toHaveBeenCalledExactlyOnceWith(rounds[5].id);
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
