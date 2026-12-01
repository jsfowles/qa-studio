import briefs from "./project-briefs.json";

type ProjectEntry = {
  /** Hosts of the previews reviewers may send rounds from. */
  previewHost: RegExp;
  ticketUrl?: (key: string) => string;
};

// A project's id is its GitHub repository.
const projects: Record<string, ProjectEntry> = {
  "mangomint/mt-www": {
    // Numbered deploy previews, and content-review branches named <owner>/cms/<task>.
    previewHost: /^(?:deploy-preview-\d+|[a-z0-9-]+-cms-[a-z0-9-]+)--mangomint-www\.netlify\.app$/,
    ticketUrl: (key) => `https://linear.app/mangomint/issue/${key}`,
  },
};

const entry = (project: string) => (Object.hasOwn(projects, project) ? projects[project] : undefined);

export const isProjectPreview = (project: string, origin: string) => {
  const url = URL.parse(origin);
  return Boolean(
    url && url.protocol === "https:" && url.origin === origin && entry(project)?.previewHost.test(url.host),
  );
};

/** What a coding agent needs to know about a project's repository, for the hand-off prompt. */
export const projectBrief = (project: string) =>
  Object.hasOwn(briefs, project) ? (briefs as Record<string, string[]>)[project].join("\n") : undefined;

export const ticketUrl = (project: string, key: string) => entry(project)?.ticketUrl?.(key);
