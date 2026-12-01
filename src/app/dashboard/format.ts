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
export const sessionKind = (key: string) =>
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
export const roundPath = (round: Round, latest: Round) =>
  `${projectPath(round.project)}/${round.session}${round.id === latest.id ? "" : `?round=${round.number}`}`;
// Rounds arrive newest first, so the first pull request title found is the latest.
export const sessionTitle = (group: Round[]) =>
  group.find((r) => r.pr_title)?.pr_title ?? sessionLabel(group[0]);
export const pullRequests = (group: Round[]) =>
  [...new Map(group.filter((r) => r.ref !== "none").map((r) => [r.ref, r])).values()].reverse();
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** One session's rounds, newest first. `shown` is the round its row opens: the newest one waiting, or the latest. */
export type Session = { rounds: Round[]; latest: Round; shown: Round; waiting: boolean };
/** Everything the projects home shows, from rounds listed newest first. `next` is the session holding the newest waiting round. */
export const overview = (projects: { id: string }[], rounds: Round[]) => {
  const groups = new Map<string, Round[]>();
  for (const r of rounds) {
    const key = r.project + "\n" + r.session;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const sessions = [...groups.values()].map((group): Session => {
    const pending = group.find((r) => !r.handed);
    return { rounds: group, latest: group[0], shown: pending ?? group[0], waiting: !!pending };
  });
  const totals = (rows: Round[]) => ({
    toReview: rows.filter((r) => !r.handed).length,
    comments: rows.reduce((total, r) => total + r.count, 0),
  });
  const newest = rounds.find((r) => !r.handed);
  return {
    ...totals(rounds),
    sessions: sessions.length,
    next: sessions.find((s) => s.shown === newest),
    projects: projects.map(({ id }) => {
      const own = sessions.filter((s) => s.latest.project === id);
      return {
        id,
        ...totals(rounds.filter((r) => r.project === id)),
        waiting: own.filter((s) => s.waiting),
        done: own.filter((s) => !s.waiting),
      };
    }),
  };
};
export const splitComment = (text: string) => {
  const first =
    new Intl.Segmenter("en", { granularity: "sentence" })
      .segment(text)
      [Symbol.iterator]()
      .next().value?.segment ?? text;
  return { title: first.trim(), body: text.slice(first.length).trim() };
};
