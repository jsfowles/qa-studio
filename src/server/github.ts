export const isRepository = (project: string) =>
  /^[a-z0-9][a-z0-9-]*\/(?!\.{1,2}$)[a-z0-9._-]+$/i.test(project);
const github = async (path: string) => {
  try {
    const response = await fetch(`https://api.github.com/repos/${path}`, {
      headers: { Authorization: `Bearer ${process.env.QA_GITHUB_TOKEN}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
};
const pullDetails = (pr: { number?: unknown; title?: unknown; merged_at?: unknown; user?: { login?: unknown } | null } | null) =>
  pr && typeof pr.title === "string" && pr.title.trim()
    ? {
      ref: String(pr.number),
      title: pr.title,
      merged: (pr.merged_at as string | null) ?? null,
      author: typeof pr.user?.login === "string" ? pr.user.login.trim() || null : null,
    }
    : null;
export const githubDetails = async (project: string, ref: string) => {
  if (!process.env.QA_GITHUB_TOKEN || !isRepository(project) || !/^\d+$/.test(ref)) return null;
  const pr = pullDetails(await github(`${project}/pulls/${ref}`));
  return pr && { title: pr.title, merged: pr.merged, author: pr.author };
};
// The newest pull request opened from a branch, for rounds sent without a PR number.
export const pullForBranch = async (project: string, branch: string, state: "open" | "all" = "all") => {
  if (!process.env.QA_GITHUB_TOKEN || !isRepository(project)) return null;
  const head = encodeURIComponent(`${project.split("/")[0]}:${branch}`);
  const pulls = await github(`${project}/pulls?state=${state}&per_page=1&head=${head}`);
  const pull = Array.isArray(pulls) ? pulls[0] : null;
  const details = pullDetails(pull);
  return details ? { ...details, open: pull.state === "open" } : null;
};
export const pullForCommit = async (project: string, commit: string) => {
  if (!process.env.QA_GITHUB_TOKEN || !isRepository(project) || !/^[0-9a-f]{7,40}$/.test(commit)) return null;
  const pulls = await github(`${project}/commits/${commit}/pulls?per_page=2`);
  if (!Array.isArray(pulls) || pulls.length !== 1) return null;
  const [pull] = pulls;
  return pull?.state === "open" || pull?.merged_at ? pullDetails(pull) : null;
};
