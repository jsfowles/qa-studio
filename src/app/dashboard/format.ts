import type { Round } from "../../server/dashboard";
export const day = (value: string) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
export const roundByline = (r: Round) =>
  [r.reviewer?.split(/[ @]/)[0], day(r.created)].filter(Boolean).join(" · ");
export const projectPath = (id: string) =>
  "/dashboard/" + id.split("/").map(encodeURIComponent).join("/");
export const resolveDashboardPath = (segments: string[], projects: { id: string }[]) => {
  // Older links encoded the slash between the repository owner and name.
  const path = segments.join("/").replace(/%(?:25)?2f/gi, "/");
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
export const linearUrl = (key: string) => `https://linear.app/mangomint/issue/${key}`;
export const branchPullsUrl = (project: string, branch: string) =>
  `https://github.com/${project}/pulls?q=${encodeURIComponent(`is:pr head:${branch}`)}`;
export const sessionPath = (r: Round) => projectPath(r.project) + "/" + r.session;
export const roundPath = (round: Round, latest: Round) =>
  sessionPath(round) + (round.id === latest.id ? "" : `?round=${round.number}`);
// Rounds arrive newest first, so the first pull request title found is the latest.
export const sessionTitle = (group: Round[]) =>
  group.find((r) => r.pr_title)?.pr_title ?? sessionLabel(group[0]);
export const pullRequests = (group: Round[]) =>
  [...new Map(group.filter((r) => r.ref !== "none").map((r) => [r.ref, r])).values()].reverse();
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const splitComment = (text: string) => {
  const first =
    new Intl.Segmenter("en", { granularity: "sentence" })
      .segment(text)
      [Symbol.iterator]()
      .next().value?.segment ?? text;
  return { title: first.trim(), body: text.slice(first.length).trim() };
};
export const handoffInstructions = (
  round: { project: string; ref: string; session: string; number: number },
  branch: string | undefined,
  preview: string
) => {
  const pr = round.ref === "none" ? "" : `PR #${round.ref}`;
  const kind = sessionKind(round.session);
  const subject = {
    ticket: `${round.session} in ${round.project}`,
    pr: `${pr} in ${round.project}`,
    branch: `${branch ?? round.session} in ${round.project}`,
    none: round.project,
  }[kind];
  const from = kind === "ticket" && pr ? `, from ${pr}` : "";
  return `Address the feedback for ${subject}, round ${round.number}${from}. Review ${preview} at each captured viewport. Use the selectors and comments below, then verify the changes.`;
};
