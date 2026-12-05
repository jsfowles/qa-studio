import type { ListedProject, Round } from "@/server/dashboard";
export const day = (value: string) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
export const projectPath = (id: string) =>
  "/dashboard/" + id.split("/").map(encodeURIComponent).join("/");
export const shortName = (id: string) => id.split("/").at(-1) || id;
export const resolveDashboardPath = (segments: string[], projects: { id: string }[]) => {
  const path = segments.join("/");
  if (!segments.length) return {};
  if (projects.some(({ id }) => id === path)) return { project: path };
  const split = path.lastIndexOf("/");
  const project = path.slice(0, split);
  if (split < 0 || !projects.some(({ id }) => id === project)) return null;
  return { project, session: path.slice(split + 1) };
};
type SessionKind = "none" | "pr" | "ticket" | "branch";
export const sessionKind = (key: string): SessionKind =>
  key === "none"
    ? "none"
    : /^\d+$/.test(key)
      ? "pr"
      : /^[A-Z]{2,5}-\d+$/.test(key)
        ? "ticket"
        : "branch";
export const sessionLabel = (r: Round) =>
  ({ none: "No pull request", pr: "#" + r.session, ticket: r.session, branch: r.branch ?? r.session })[
    sessionKind(r.session)
  ];
export const branchPullsUrl = (project: string, branch: string) =>
  `https://github.com/${project}/pulls?q=${encodeURIComponent(`is:pr head:${branch}`)}`;
const sessionPath = ({ project, session }: Pick<Round, "project" | "session">) =>
  `${projectPath(project)}/${encodeURIComponent(session)}`;
export const roundPath = (round: Round, latest: Round) =>
  `${sessionPath(round)}${round.id === latest.id ? "" : `?round=${round.number}`}`;
export const exactRoundPath = (round: Pick<Round, "project" | "session" | "id">) =>
  `${sessionPath(round)}?round=${encodeURIComponent(round.id)}`;
export const commentAnchor = (comment: string) => `comment-${comment}`;
export const exactCommentPath = (round: Pick<Round, "project" | "session" | "id">, comment: string) =>
  `${exactRoundPath(round)}#${commentAnchor(comment)}`;
// Rounds arrive newest first, so the first pull request title found is the latest.
export const sessionTitle = (group: Round[]) =>
  group.find((r) => r.pr_title)?.pr_title ?? sessionLabel(group[0]);
export const pullRequests = (group: Round[]) =>
  [...new Map(group.filter((r) => r.ref !== "none").map((r) => [r.ref, r])).values()].reverse();
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const sidebarRound = (round: Round, count = 1) => {
  const kind = sessionKind(round.session);
  const label = sessionLabel(round);
  const title = kind === "pr" ? round.pr_title || `Pull request ${label}` : label;
  const details = count > 1 ? [plural(count, "round")] : [`Round ${round.number}`, round.reviewer?.split(/[ @]/)[0]];
  const pr = kind === "pr"
    ? round.pr_title ? `PR ${label}` : null
    : round.ref !== "none" ? `PR #${round.ref}` : null;
  return {
    href: exactRoundPath(round),
    title,
    byline: details.filter(Boolean).join(" · "),
    pr,
    branch: kind === "branch" ? null : round.branch,
    created: round.created,
    openCount: round.openCount,
    openPriorities: round.openPriorities,
    firstHigh: round.firstHigh,
  };
};
/** Rounds arrive newest first. The first round of each project determines its sidebar position. */
export const overview = (projects: ListedProject[], rounds: Round[]) => {
  const byProject = new Map<string, Round[]>();
  for (const round of rounds) {
    const own = byProject.get(round.project);
    if (own) own.push(round);
    else byProject.set(round.project, [round]);
  }
  const withIcons = new Map<string, ListedProject>();
  const sourceCounts = new Map<string, number>();
  for (const project of projects) {
    const { id, hasIcon, iconSource } = project;
    if (!byProject.has(id)) byProject.set(id, []);
    if (hasIcon) {
      withIcons.set(id, project);
      if (iconSource) sourceCounts.set(iconSource, (sourceCounts.get(iconSource) ?? 0) + 1);
    }
  }
  return Array.from(byProject, ([id, own]) => {
    const project = withIcons.get(id);
    const shared = project?.iconSource && (sourceCounts.get(project.iconSource) ?? 0) > 1;
    const waiting: ReturnType<typeof sidebarRound>[] = [];
    const done = new Map<string, { latest: Round; count: number }>();
    for (const round of own) {
      if (!round.handed) {
        waiting.push(sidebarRound(round));
        continue;
      }
      const group = done.get(round.session);
      if (group) group.count++;
      else done.set(round.session, { latest: round, count: 1 });
    }
    return {
      id,
      iconUrl: project && !shared ? `/dashboard/icon?project=${encodeURIComponent(id)}` : null,
      roundCount: own.length,
      openCount: waiting.reduce((n, round) => n + round.openCount, 0),
      highCount: waiting.reduce((n, round) => n + round.openPriorities.high, 0),
      waiting,
      doneCount: own.length - waiting.length,
      done: Array.from(done.values(), ({ latest, count }) => sidebarRound(latest, count)),
    };
  });
};
export const splitComment = (text: string) => {
  const first =
    new Intl.Segmenter("en", { granularity: "sentence" })
      .segment(text)
      [Symbol.iterator]()
      .next().value?.segment ?? text;
  return { title: first.trim(), body: text.slice(first.length).trim() };
};
