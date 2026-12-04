import type { Round } from "@/server/dashboard";
export const day = (value: string) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
export const projectPath = (id: string) =>
  "/dashboard/" + id.split("/").map(encodeURIComponent).join("/");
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
const sidebarRound = (round: Round) => {
  const kind = sessionKind(round.session);
  const hasPull = round.ref !== "none";
  const title = round.pr_title || sessionLabel(round);
  const source = hasPull ? "#" + round.ref : kind === "branch" ? "Branch only" : "";
  const icon: SessionKind | "handed" = round.handed ? "handed"
    : round.reviewer === "Imported" ? "none"
    : hasPull ? "pr"
    : kind;
  return {
    href: exactRoundPath(round),
    title,
    byline: [source !== title && source, `Round ${round.number}`, round.reviewer?.split(/[ @]/)[0]].filter(Boolean).join(" · "),
    created: round.created,
    icon,
    green: hasPull || round.handed,
    count: round.count,
    priorities: round.priorities,
  } as const;
};
/** Rounds arrive newest first. The first round of each project determines its sidebar position. */
export const overview = (projects: { id: string }[], rounds: Round[]) => {
  const byProject = new Map<string, Round[]>();
  for (const round of rounds) {
    const own = byProject.get(round.project);
    if (own) own.push(round);
    else byProject.set(round.project, [round]);
  }
  for (const { id } of projects) {
    if (!byProject.has(id)) byProject.set(id, []);
  }
  return Array.from(byProject, ([id, own]) => ({
    id,
    sessions: new Set(own.map((round) => round.session)).size,
    comments: own.reduce((n, round) => n + round.count, 0),
    waiting: own.filter((round) => !round.handed).map(sidebarRound),
    done: own.filter((round) => round.handed).map(sidebarRound),
  }));
};
export const splitComment = (text: string) => {
  const first =
    new Intl.Segmenter("en", { granularity: "sentence" })
      .segment(text)
      [Symbol.iterator]()
      .next().value?.segment ?? text;
  return { title: first.trim(), body: text.slice(first.length).trim() };
};
