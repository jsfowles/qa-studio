import { linearIssueKey, type Project, type Round } from "../shared/model";

export type DeskFilters = {
  filter: "all" | "submitted" | "approved";
  search: string;
  highOnly: boolean;
};

export function slug(value: string, max = 48) {
  return value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "").slice(0, max).replace(/-$/, "");
}

export function issuePath(project: Project | undefined, issue?: string) {
  const repo = slug(project?.repoName ?? "", 100);
  const key = linearIssueKey(issue).toLowerCase();
  return repo && key ? `/${repo}/${key}` : "";
}

export type RoundRefs = Pick<Round, "linearIssue" | "pullRequest">;

export function issueIdentity(url?: string) {
  const key = linearIssueKey(url);
  return key && url ? `${new URL(url).pathname.split("/")[1].toLowerCase()}/${key}` : "";
}

function projectReferences(project: Project, rounds: Round[]): RoundRefs {
  const inherited = rounds[0]?.linearIssue;
  const inheritedId = issueIdentity(inherited);
  const shared = inheritedId && rounds.every((round) => !round.linearIssueOverride && issueIdentity(round.linearIssue) === inheritedId);
  const linearIssue = project.linearIssue ||
    (shared ? inherited : undefined);
  const id = issueIdentity(linearIssue);
  if (!id) return {};
  const pulls = new Map(rounds.flatMap((round) => round.pullRequest && issueIdentity(round.linearIssue) === id
    ? [[round.pullRequest.url, round.pullRequest] as const] : []));
  return { linearIssue, pullRequest: pulls.size === 1 ? pulls.values().next().value : undefined };
}

export function displayIssueTitle(title: string, url?: string) {
  const issue = linearIssueKey(url);
  if (!issue) return title;
  const prefix = new RegExp(`^(?:\\[${issue}\\]|${issue})(?:\\s*[:·]\\s*|\\s+-\\s+|\\s+)`, "i");
  const suffix = new RegExp(`\\s+·\\s+${issue}$`, "i");
  return title.replace(prefix, "").replace(suffix, "").trim() || title;
}

export function groupRounds(rounds: Round[]) {
  const groups = new Map<string, Round[]>();
  for (const round of rounds) {
    const group = groups.get(round.projectId);
    if (group) group.push(round);
    else groups.set(round.projectId, [round]);
  }
  return groups;
}

export function buildDeskRounds(rounds: Round[], projects: Project[]) {
  const saved = rounds.filter((round) => !round.deletedAt);
  const groups = groupRounds(saved);
  const numbers = new Map<string, number>();
  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) =>
      (a.round ?? 0) - (b.round ?? 0) || a.createdAt.localeCompare(b.createdAt),
    );
    ordered.forEach((round, i) => numbers.set(round.id, i + 1));
  }
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const active = saved.filter((round) => !projectById.get(round.projectId)?.archivedAt);
  const refs = new Map(projects.map((project) => [
    project.id, projectReferences(project, groups.get(project.id) ?? []),
  ]));

  function inScope({ projectId, issue, repo }: { projectId?: string; issue?: string; repo?: string }) {
    if (issue) return saved.filter((round) =>
      issuePath(projectById.get(round.projectId) ?? round.project, round.linearIssue) === issue,
    );
    if (projectId) return groups.get(projectId) ?? [];
    if (repo) return active.filter((round) => projectById.get(round.projectId)?.repoName === repo);
    return active;
  }

  return {
    inScope,
    references: (projectId: string) => refs.get(projectId),
    number: (id: string) => numbers.get(id),
    count: (projectId?: string) => projectId ? groups.get(projectId)?.length ?? 0 : active.length,
    roundLabel(id: string) {
      const number = numbers.get(id);
      return number ? `Round ${number}` : "Round";
    },
    projectName(project: Project) {
      return displayIssueTitle(project.name, refs.get(project.id)?.linearIssue);
    },
  };
}

export function reviewQueue(rounds: Round[], { filter, search, highOnly }: DeskFilters, roundLabel: (id: string) => string) {
  const pending = rounds.filter((r) => r.status === "submitted");
  const highRounds = pending.filter((r) => r.priorities.high > 0);
  const highComments = highRounds.reduce((total, r) => total + r.priorities.high, 0);
  const next = pending.reduce<Round | undefined>((pick, round) => {
    if (!pick) return round;
    const priority = round.priorities.high - pick.priorities.high;
    return priority > 0 || (priority === 0 && round.createdAt > pick.createdAt) ? round : pick;
  }, undefined);
  const query = search.trim().toLowerCase();
  const status = highOnly ? "submitted" : filter;
  const visible = rounds.filter((r) => {
    const pr = r.pullRequest ? ` PR #${r.pullRequest.number}` : "";
    const text = `${r.title} ${r.project.name} ${r.author.name} ${roundLabel(r.id)} ${linearIssueKey(r.linearIssue)}${pr}`;
    return (status === "all" || r.status === status) && (!highOnly || r.priorities.high > 0) && text.toLowerCase().includes(query);
  });
  const searching = Boolean(query || highOnly || filter !== "all");
  return { pendingCount: pending.length, highCount: highRounds.length, highComments, next, query, status, visible, searching };
}
