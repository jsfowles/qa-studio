import { describe, expect, test } from "vitest";
import { buildDeskRounds, groupRounds, reviewQueue } from "../src/app/deskRounds";
import { defaultBreakpoints, type Project, type Round } from "../src/shared/model";

const issue = "https://linear.app/mangomint/issue/GROW-89/competitor-pages";
const project: Project = {
  id: "competitors", name: "GROW-89 · Competitor pages", repoName: "mt-www", linearIssue: issue,
  branch: "", repo: "", baseSha: "", previewUrl: "https://preview.example.com",
  origins: ["https://preview.example.com"], breakpoints: defaultBreakpoints,
};

function round(id: string, number: number, changes: Partial<Round> = {}): Round {
  return {
    id, title: "Compare page", round: number, projectId: project.id, project,
    linearIssue: issue, status: "submitted", author: { name: "Reviewer", id: "reviewer", email: "", role: "reviewer" },
    comments: 1, pages: 1, priorities: { high: 0, medium: 1, low: 0 }, version: 1, hash: "",
    approvedAt: null, approvedBy: null, jobId: null, result: null, events: [],
    createdAt: `2026-01-0${number}T00:00:00Z`, ...changes,
  };
}

describe("review desk", () => {
  test("numbers visible rounds per project while preserving the submitted list order", () => {
    const other = { ...project, id: "other", repoName: "another-repo" };
    const newest = round("new", 4);
    const first = round("first", 1);
    const separate = round("other", 6, { project: other, projectId: other.id });
    const rows = [newest, separate, round("removed", 3, { deletedAt: newest.createdAt }), first];
    const desk = buildDeskRounds(rows, [project, other]);
    expect(desk.inScope({})).toEqual([newest, separate, first]);
    expect(desk.count()).toBe(3);
    expect(desk.count(project.id)).toBe(2);
    expect(desk.roundLabel("new")).toBe("Round 2");
    expect(desk.roundLabel("other")).toBe("Round 1");
    expect(desk.number("removed")).toBeUndefined();
    expect(desk.inScope({ repo: "mt-www" })).toEqual([newest, first]);
    expect(desk.inScope({ issue: "/mt-www/grow-89", projectId: other.id })).toEqual([newest, first]);
    expect(desk.projectName(project)).toBe("Competitor pages");
    expect([...groupRounds(desk.inScope({})).keys()]).toEqual([project.id, other.id]);
  });

  test("filters the list without changing which submitted round needs review next", () => {
    const approved = round("approved", 1, { status: "approved", pullRequest: { number: 42, url: "https://github.com/example/site/pull/42" } });
    const urgent = round("urgent", 2, { priorities: { high: 1, medium: 0, low: 0 } });
    const recent = round("recent", 3);
    const desk = buildDeskRounds([recent, urgent, approved], [project]);
    const rows = desk.inScope({ projectId: project.id });
    const queue = reviewQueue(rows, { search: " pr #42 ", filter: "approved", highOnly: false }, desk.roundLabel);
    expect(queue.visible).toEqual([approved]);
    expect(queue.next).toBe(urgent);
    expect(queue.pendingCount).toBe(2);
    const high = reviewQueue(rows, { search: "Round 2", filter: "approved", highOnly: true }, desk.roundLabel);
    expect(high.visible).toEqual([urgent]);
  });

  test("keeps archived projects out of aggregate queues and preserves their round history", () => {
    const archivedProject = { ...project, archivedAt: "2026-01-04T00:00:00Z" };
    const currentProject = { ...project, id: "current", linearIssue: undefined };
    const archivedRound = round("archived", 1, { priorities: { high: 2, medium: 0, low: 0 } });
    const currentRound = round("current", 1, {
      project: currentProject, projectId: currentProject.id, linearIssue: undefined,
    });
    const desk = buildDeskRounds([archivedRound, currentRound], [archivedProject, currentProject]);
    expect(desk.inScope({})).toEqual([currentRound]);
    expect(desk.inScope({ repo: "mt-www" })).toEqual([currentRound]);
    expect(desk.count()).toBe(1);
    expect(desk.inScope({ projectId: project.id })).toEqual([archivedRound]);
    expect(desk.inScope({ issue: "/mt-www/grow-89" })).toEqual([archivedRound]);
    expect(desk.count(project.id)).toBe(1);
    expect(desk.roundLabel(archivedRound.id)).toBe("Round 1");
  });
});
