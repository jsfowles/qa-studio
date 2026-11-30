import { expect, it, vi } from "vitest";
import { handoffInstructions, projectPath, resolveDashboardPath, splitComment } from "../src/app/dashboard/format";
import { database } from "../src/server/database";
import { githubDetails, pullForBranch, roundExport } from "../src/server/dashboard";
import { receiveRound, sessionKey } from "../src/server/round-intake";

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

it("opens owner/repo review links and existing encoded bookmarks", () => {
  const project = "mangomint/mt-www";
  const projects = [{ id: project }];
  expect(projectPath(project)).toBe("/dashboard/mangomint/mt-www");
  for (const path of [["mangomint", "mt-www"], [project], ["mangomint%2Fmt-www"], ["mangomint%252Fmt-www"]]) {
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

it("names the session and pull request in the hand-off instructions", () => {
  const round = { project: "mangomint/mt-www", ref: "1551", session: "GROW-184", number: 3 };
  const preview = "https://deploy-preview-1551--mangomint-www.netlify.app/";
  expect(handoffInstructions(round, "jakef/grow-184-keyboard", preview)).toBe(
    `Address the feedback for GROW-184 in mangomint/mt-www, round 3, from PR #1551. Review ${preview} at each captured viewport. Use the selectors and comments below, then verify the changes.`
  );
  expect(handoffInstructions({ ...round, session: "1551", number: 1 }, undefined, preview)).toMatch(
    /^Address the feedback for PR #1551 in mangomint\/mt-www, round 1\. /
  );
  expect(handoffInstructions({ ...round, ref: "none", session: "jakef-copy" }, "jakef/copy", preview)).toMatch(
    /^Address the feedback for jakef\/copy in mangomint\/mt-www, round 3\. /
  );
});

it.skipIf(process.env.QA_VERIFY_REMOVAL !== "1")(
  "deletes only the selected QA records and their attachments",
  async () => {
    const db = database();
    const project = "removal-test-" + crypto.randomUUID();
    const other = project + "-other";
    const { removeFromDashboard } = await import("../src/server/dashboard");
    const ids = await db.begin(async tx => {
      const result: string[] = [];
      for (const owner of [project, other]) {
        await tx`INSERT INTO qa_projects (id) VALUES (${owner})`;
        for (const ref of ["1", "2"]) {
          await tx`INSERT INTO qa_reviews (project,ref) VALUES (${owner},${ref})`;
          for (const number of [1, 2]) {
            const id = crypto.randomUUID(), comment = crypto.randomUUID();
            await tx`INSERT INTO qa_rounds (id,project,ref,session,number,export) VALUES (${id},${owner},${ref},${ref},${number},'{}')`;
            await tx`INSERT INTO qa_comments VALUES (${id},${comment},1,'{}')`;
            await tx`INSERT INTO qa_screenshots VALUES (${id},${comment},'image/png',${Buffer.from("fixture")})`;
            result.push(id);
          }
        }
      }
      return result;
    });
    const remaining = async () => (
      await db`SELECT r.id FROM qa_rounds r JOIN qa_comments c ON c.round_id=r.id
        JOIN qa_screenshots s ON s.round_id=c.round_id AND s.comment_id=c.id
        WHERE r.project IN (${project},${other})`
    ).map(row => row.id).sort();
    try {
      await removeFromDashboard({ kind: "round", project, session: "1", id: ids[0] });
      expect(await remaining()).toEqual(ids.slice(1).sort());
      await removeFromDashboard({ kind: "session", project, session: "1" });
      expect(await remaining()).toEqual(ids.slice(2).sort());
      expect((await db`SELECT ref FROM qa_reviews WHERE project=${project}`).map(r => r.ref)).toEqual(["2"]);
      await removeFromDashboard({ kind: "project", project });
      expect(await remaining()).toEqual(ids.slice(4).sort());
      expect(await db`SELECT id FROM qa_projects WHERE id=${project}`).toHaveLength(0);
    } finally {
      for (const id of [project, other]) await removeFromDashboard({kind:"project",project:id});
      await db.end();
    }
  }, 30000
);

it("looks up the project repository and tolerates unavailable PR metadata", async () => {
  vi.stubEnv("QA_GITHUB_TOKEN", "test");
  const lookup = vi.fn()
    .mockResolvedValueOnce(Response.json({ title: "Update layout", merged_at: null }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", lookup);
  try {
    expect(await githubDetails("other-org/web.app", "42")).toEqual({ title: "Update layout", merged: null });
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
    expect(await pullForBranch("mangomint/mt-www", "jakef/cms-grow-130")).toEqual({
      ref: "1580", title: "New identity page template sections", merged: null,
    });
    expect(lookup.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/mangomint/mt-www/pulls?state=all&per_page=1&head=mangomint%3Ajakef%2Fcms-grow-130"
    );
    expect(await pullForBranch("mangomint/mt-www", "no-pr-yet")).toBeNull();
    expect(await pullForBranch("page-feedback", "jakef/x")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
