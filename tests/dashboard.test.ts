import { expect, it, vi } from "vitest";
import { overview, projectPath, resolveDashboardPath, splitComment } from "@/app/dashboard/format";
import { database } from "@/server/database";
import { githubDetails, pullForBranch, pullForCommit } from "@/server/github";
import { roundExport, type Round } from "@/server/dashboard";
import { receiveRound, sessionKey } from "@/server/round-intake";

it("keeps single-sentence comments intact and splits longer feedback", () => {
  expect(splitComment("Make this blue. Use the link color.")).toEqual({
    title: "Make this blue.",
    body: "Use the link color.",
  });
  expect(splitComment("Move this up")).toEqual({
    title: "Move this up",
    body: "",
  });
});

// Needs real concurrent connections, which the in-process test database does not have.
it.skipIf(process.env.QA_VERIFY_DEV !== "1")(
  "numbers simultaneous rounds, preserves screenshots and deduplicates retries",
  async () => {
    if (process.env.NEON_BRANCH !== "development")
      throw Error("Requires the Neon development branch");
    const db = database();
    const project = "local-check-" + crypto.randomUUID();
    try {
      const [source] = await db`select round_id from qa_screenshots limit 1`;
      const original = await roundExport(source.round_id);
      const feedback = structuredClone(original!.feedback);
      feedback.project.id = feedback.batch.projectId = project;
      const from = { project, origin: new URL(feedback.project.previewUrl).origin };
      const reviewer = { name: "Local check", email: null };
      const other = structuredClone(feedback);
      other.batch.annotations[0].comment += " (second round)";
      const [first, second] = await Promise.all([
        receiveRound(feedback, from, reviewer),
        receiveRound(other, from, reviewer),
      ]);
      expect([first?.status, second?.status]).toEqual(["created", "created"]);
      expect((await receiveRound(feedback, from, reviewer))?.status).toBe("duplicate");
      expect(
        (
          await db`select number from qa_rounds where project=${project} order by number`
        ).map((r) => r.number)
      ).toEqual([1, 2]);
      expect((await roundExport(first!.id))?.feedback).toEqual(feedback);
    } finally {
      await db.begin(async (tx) => {
        await tx`delete from qa_screenshots where round_id in (select id from qa_rounds where project=${project})`;
        await tx`delete from qa_comments where round_id in (select id from qa_rounds where project=${project})`;
        await tx`delete from qa_rounds where project=${project}`;
        await tx`delete from qa_reviews where project=${project}`;
        await tx`delete from qa_projects where id=${project}`;
      });
    }
  },
  20000
);

it("opens owner/repo review links", () => {
  const project = "mangomint/mt-www";
  const projects = [{ id: project }];
  expect(projectPath(project)).toBe("/dashboard/mangomint/mt-www");
  for (const path of [["mangomint", "mt-www"], [project]]) {
    expect(resolveDashboardPath(path, projects)).toEqual({ project });
    expect(resolveDashboardPath([...path, "1550"], projects)).toEqual({ project, session: "1550" });
  }
  expect(resolveDashboardPath(["unregistered", "1550"], projects)).toBeNull();
});

it("groups rounds by Linear ticket, then pull request, then branch", () => {
  expect(sessionKey("jakef/grow-184-keyboard", "1551", "Keyboard follow-up")).toBe("GROW-184");
  expect(sessionKey("grow-184", undefined, null)).toBe("GROW-184");
  expect(sessionKey("jakef/cards", "1542", "GROW-184: Add comparison cards")).toBe("GROW-184");
  expect(sessionKey("jakef/cards", "1542", "Add comparison cards")).toBe("1542");
  expect(sessionKey("jakef/pricing-copy", undefined, null)).toBe("jakef-pricing-copy");
  expect(sessionKey("release/v2-2026", undefined, null)).toBe("release-v2-2026");
  expect(sessionKey(undefined, undefined, null)).toBe("none");
});

it("looks up the project repository and tolerates unavailable PR metadata", async () => {
  vi.stubEnv("QA_GITHUB_TOKEN", "test");
  const lookup = vi.fn()
    .mockResolvedValueOnce(Response.json({ title: "Update layout", merged_at: null, user: { login: " sam-dev " } }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", lookup);
  try {
    expect(await githubDetails("other-org/web.app", "42")).toEqual({ title: "Update layout", merged: null, author: "sam-dev" });
    expect(lookup.mock.calls[0][0]).toBe("https://api.github.com/repos/other-org/web.app/pulls/42");
    expect(await githubDetails("other-org/web.app", "43")).toBeNull();
    expect(await githubDetails("other-org/..", "42")).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("finds the pull request a branch opened", async () => {
  vi.stubEnv("QA_GITHUB_TOKEN", "test");
  const lookup = vi.fn()
    .mockResolvedValueOnce(Response.json([{ number: 1580, title: "New identity page template sections", merged_at: null }]))
    .mockResolvedValueOnce(Response.json([]));
  vi.stubGlobal("fetch", lookup);
  try {
    expect(await pullForBranch("mangomint/mt-www", "jakef/cms-grow-130")).toMatchObject({
      ref: "1580", title: "New identity page template sections", merged: null, author: null,
    });
    expect(lookup.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/mangomint/mt-www/pulls?state=all&per_page=1&head=mangomint%3Ajakef%2Fcms-grow-130"
    );
    expect(await pullForBranch("mangomint/mt-www", "no-pr-yet", "open")).toBeNull();
    expect(lookup.mock.calls[1][0]).toContain("state=open&");
    expect(await pullForBranch("page-feedback", "jakef/x")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("links a commit to a single open or merged PR", async () => {
  const draft = { number: 7763, title: "Add QA Studio", state: "open", draft: true };
  const closed = { ...draft, state: "closed", merged_at: null };
  const merged = { ...closed, merged_at: "2026-01-02T00:00:00Z" };
  vi.stubEnv("QA_GITHUB_TOKEN", "test");
  const lookup = vi.fn();
  vi.stubGlobal("fetch", lookup);
  try {
    for (const [matches, ref] of [
      [[draft], "7763"],
      [[merged], "7763"],
      [[closed], null],
      [[draft, { ...draft, number: 7764 }], null],
      [[], null],
    ] as const) {
      lookup.mockResolvedValueOnce(Response.json(matches));
      const result = await pullForCommit("mangomint/mt-app", "a".repeat(40));
      expect(result?.ref ?? null).toBe(ref);
    }
    expect(lookup.mock.calls[0][0]).toBe(`https://api.github.com/repos/mangomint/mt-app/commits/${"a".repeat(40)}/pulls?per_page=2`);
    expect(await pullForCommit("mangomint/mt-app", "../pulls")).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(5);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("groups rounds to review and done rounds on the projects home", () => {
  const round = (id: string, project: string, session: string, handed: boolean, count: number) =>
    ({ id, number: 1, project, session, handed, count, ref: "none", openCount: count,
      openPriorities: { high: count > 0 ? 1 : 0, medium: 0, low: 0 } }) as Round;
  // A newer open round in GROW-1 must not become the link for its completed rounds.
  const rounds = [
    round("c", "acme/www", "GROW-1", false, 1),
    { ...round("a", "acme/www", "GROW-1", true, 2), ref: "45", branch: "work/grow-1" },
    round("b", "acme/www", "GROW-2", false, 3),
    round("d", "acme/app", "12", true, 4),
    { ...round("e", "acme/www", "12", true, 0), ref: "12" },
    { ...round("f", "acme/www", "GROW-1", true, 0), ref: "41", branch: "work/grow-1-old" },
  ];
  const projects = ["acme/app", "acme/www", "acme/empty"].map((id) => ({ id, hasIcon: false, iconSource: null }));
  const view = overview(projects, rounds);

  expect(view.map(({ id }) => id)).toEqual(["acme/www", "acme/app", "acme/empty"]);
  const [www, app, empty] = view;
  expect(www).toMatchObject({ roundCount: 5, openCount: 4, highCount: 2, doneCount: 3 });
  expect(www.waiting.map((round) => round.href)).toEqual(["/dashboard/acme/www/GROW-1?round=c", "/dashboard/acme/www/GROW-2?round=b"]);
  expect(www.done.map((round) => round.href)).toEqual(["/dashboard/acme/www/GROW-1?round=a", "/dashboard/acme/www/12?round=e"]);
  expect(www.done[0]).toMatchObject({ byline: "2 rounds", pr: "PR #45", branch: "work/grow-1" });
  expect(www.done[1]).toMatchObject({ title: "Pull request #12", byline: "Round 1", pr: null });
  expect(app.done.map((round) => round.href)).toEqual(["/dashboard/acme/app/12?round=d"]);
  expect(app).toMatchObject({ roundCount: 1, openCount: 0, highCount: 0 });
  expect(empty).toMatchObject({ roundCount: 0, openCount: 0, highCount: 0, waiting: [], done: [] });
  expect(overview([], [])).toEqual([]);
});
