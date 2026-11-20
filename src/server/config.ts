import { randomBytes } from "node:crypto";
import { z } from "zod";
import { breakpointSchema, validBreakpointRanges } from "../shared/model.js";

export type Env = Record<string, string | undefined>;
const projectSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(160),
  repo: z.string().min(1).max(500),
  branch: z.string().min(1).max(300),
  baseSha: z.string().regex(/^[a-f0-9]{40}$/),
  previewUrl: z.string().url(),
  origins: z.array(z.string().url()).min(1).max(30),
  breakpoints: z.array(breakpointSchema).length(3),
});
export function loopback(value: string) {
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
function submissionOrigin(value: string | undefined, production: boolean) {
  if (!value) return "";
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username || url.password || url.pathname !== "/" ||
    url.search || url.hash || (production && url.protocol !== "https:")
  )
    throw new Error("Use an exact submission service origin.");
  return url.origin;
}
export function settings(env: Env) {
  const production =
    env.NODE_ENV === "production" ||
    Boolean(env.NETLIFY) ||
    Boolean(env.VERCEL);
  const appUrl = env.APP_URL || (production ? "" : "http://127.0.0.1:4318");
  let appOrigin = "";
  try {
    const url = new URL(appUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      (production && url.protocol !== "https:")
    )
      throw new Error("Invalid app URL.");
    appOrigin = url.origin;
  } catch {
    /* Fail closed below. */
  }
  const local = !production && env.QA_LOCAL_AUTH === "1" && loopback(appUrl);
  const projects = env.QA_PROJECTS_JSON
    ? z
        .array(projectSchema)
        .min(1)
        .max(100)
        .parse(JSON.parse(env.QA_PROJECTS_JSON))
    : [];
  for (const project of projects) {
    project.origins = project.origins.map((value) => {
      const u = new URL(value);
      if (
        !["http:", "https:"].includes(u.protocol) ||
        u.username ||
        u.password ||
        u.origin !== value
      )
        throw new Error("Project origins must be exact HTTP origins.");
      return u.origin;
    });
    if (!project.origins.includes(new URL(project.previewUrl).origin))
      throw new Error("Preview origin must be allowed.");
    if (!validBreakpointRanges(project.breakpoints))
      throw new Error("Breakpoints must cover contiguous non-overlapping ranges.");
  }
  if (new Set(projects.map((p) => p.id)).size !== projects.length)
    throw new Error("Project IDs must be unique.");
  const authenticatedReceiver = env.QA_MODE === "authenticated-submit";
  const submitSessionSecret = env.QA_SUBMIT_SESSION_SECRET || "";
  const secret = authenticatedReceiver ? submitSessionSecret
    : env.QA_SESSION_SECRET || (local ? randomBytes(48).toString("hex") : "");
  const submitOnly = env.QA_MODE === "submit" || authenticatedReceiver;
  const protectedMode = !submitOnly && production && env.VERCEL === "1" && env.QA_AUTH_MODE === "vercel";
  const vercelOAuth = !submitOnly && !local && env.QA_AUTH_MODE === "vercel-oauth";
  const googleClientId = env.QA_GOOGLE_CLIENT_ID || "";
  const googleDomain = (env.QA_GOOGLE_DOMAIN || "").toLowerCase();
  const vercelClientId = env.QA_VERCEL_CLIENT_ID?.trim() || "";
  const vercelClientSecret = env.QA_VERCEL_CLIENT_SECRET || "";
  const vercelDomain = env.QA_VERCEL_DOMAIN?.trim().toLowerCase() || "";
  const reviewers = new Set(
    (env.QA_REVIEWERS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const githubRepos = [...new Set(
    (env.QA_GITHUB_REPOS || "")
      .split(",")
      .map((repo) => repo.trim().toLowerCase())
      .filter((repo) => /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/.test(repo)),
  )];
  const submitUrl = submissionOrigin(env.QA_SUBMIT_URL, production);
  const authenticatedSubmitUrl = submissionOrigin(env.QA_AUTHENTICATED_SUBMIT_URL, production);
  const hasProvider = vercelOAuth
    ? vercelClientId && vercelClientSecret && vercelDomain
    : googleClientId && googleDomain;
  const configured = Boolean(
    appOrigin &&
    (submitOnly ? (local || Boolean(env.BLOB_READ_WRITE_TOKEN)) &&
      (!authenticatedReceiver || secret.length >= 32) :
      secret.length >= 32 && (local || protectedMode || (hasProvider && reviewers.size))),
  );
  return {
    production,
    submitOnly,
    authenticatedReceiver,
    submitUrl,
    authenticatedSubmitUrl,
    local,
    protectedMode,
    vercelOAuth,
    appOrigin,
    projects,
    secret,
    submitSessionSecret,
    googleClientId,
    googleDomain,
    vercelClientId,
    vercelClientSecret,
    vercelDomain,
    reviewers,
    githubRepos,
    githubToken: env.QA_GITHUB_TOKEN?.trim() || "",
    configured,
    dbUrl: env.DATABASE_URL || env.NETLIFY_DB_URL,
    blobToken: env.BLOB_READ_WRITE_TOKEN || "",
    dataDir: env.QA_DATA_DIR || ".data",
    workerToken: env.QA_WORKER_TOKEN || "",
  };
}
export type Settings = ReturnType<typeof settings>;
