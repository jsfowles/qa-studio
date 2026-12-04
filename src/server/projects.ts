import briefs from "./project-briefs.json";

type ProjectEntry = {
  /** Hosts of the previews reviewers may send rounds from. */
  previewHost: RegExp;
};

// A project's id is its GitHub repository.
const projects: Record<string, ProjectEntry> = {
  "mangomint/mt-www": {
    // Numbered deploy previews, and content-review branches named <owner>/cms/<task>.
    previewHost: /^(?:deploy-preview-\d+|[a-z0-9-]+-cms-[a-z0-9-]+)--mangomint-www\.netlify\.app$/,
  },
  "mangomint/mt-grove": {
    previewHost: /^(?:mt-grove|mt-grove-git-(?!(?:main|master)-mangomint\.)[a-z0-9-]+-mangomint)\.vercel\.app$/,
  },
  "mangomint/mt-highlights": {
    previewHost: /^(?!(?:main|master|(?:agent-)?[a-f0-9]{24})--)[a-z0-9-]+--mt-highlights\.netlify\.app$/,
  },
  "mangomint/mt-mira-astro": {
    previewHost: /^mt-mira-astro-git-(?!(?:main|master)-mangomint\.)[a-z0-9-]+-mangomint\.vercel\.app$/,
  },
  "mangomint/mt-app": {
    // Beta deployments, pooled PR boxes, and current and legacy standalone boxes.
    previewHost: /^(?:beta[2-6]?-app\.mangomint\.com|app\.(?:pr-[a-z]+-[a-z]+-[a-z]+|[a-f0-9]{3}-(?!(?:master|main)\.)[a-z0-9-]+|[a-f0-9]{6}-[a-z0-9-]+)\.mangomint\.dev)$/,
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

export const ticketUrl = (project: string, key: string) =>
  project.startsWith("mangomint/") && entry(project) ? `https://linear.app/mangomint/issue/${key}` : undefined;
