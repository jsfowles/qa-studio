import { expect, it } from "vitest";
import { isProjectPreview, projectBrief, ticketUrl } from "@/server/projects";

const mtWww = "mangomint/mt-www";

it("accepts a project's deploy previews and content-review branches", () => {
  expect(isProjectPreview(mtWww, "https://deploy-preview-1544--mangomint-www.netlify.app")).toBe(true);
  expect(isProjectPreview(mtWww, "https://deploy-preview-2001--mangomint-www.netlify.app")).toBe(true);
  expect(isProjectPreview(mtWww, "https://jakef-cms-grow-130-identity-v2--mangomint-www.netlify.app")).toBe(true);
});

it("refuses other hosts, other deploys of the site and unknown projects", () => {
  for (const origin of [
    "https://example.com",
    "https://preview--mangomint-www.netlify.app",
    "https://split-trial-bg-blur--mangomint-www.netlify.app",
    "https://6b08ee1f4b5ae7454f730a58--mangomint-www.netlify.app",
    "https://mangomint-www.netlify.app",
    "https://deploy-preview-1544--mangomint-www.netlify.app.evil.example",
    "https://deploy-preview-1544--other-site.netlify.app",
    "http://deploy-preview-1544--mangomint-www.netlify.app",
    "https://deploy-preview-1544--mangomint-www.netlify.app:8443",
    "https://deploy-preview-1544--mangomint-www.netlify.app/",
  ]) {
    expect(isProjectPreview(mtWww, origin), origin).toBe(false);
  }
  expect(isProjectPreview("someone/else", "https://deploy-preview-1544--mangomint-www.netlify.app")).toBe(false);
  expect(isProjectPreview("constructor", "https://deploy-preview-1544--mangomint-www.netlify.app")).toBe(false);
});

it.each([
  ["mt-www", "GROW-130"],
  ["mt-grove", "GROW-190"],
  ["mt-highlights", "GROW-130"],
  ["mt-mira-astro", "GROW-202"],
  ["mt-app", "UI-157"],
])("links %s tickets in Mangomint's Linear workspace", (repo, key) => {
  expect(ticketUrl("mangomint/" + repo, key)).toBe("https://linear.app/mangomint/issue/" + key);
});

it("omits Linear links for unregistered projects", () => {
  expect(ticketUrl("mangomint/unknown", "GROW-130")).toBeUndefined();
  expect(ticketUrl("someone/else", "GROW-130")).toBeUndefined();
});

it("accepts only the exact live Grove origin for the Grove project", () => {
  const live = "https://mt-grove.vercel.app";
  const grove = "mangomint/mt-grove";
  expect(isProjectPreview(grove, live)).toBe(true);
  expect(isProjectPreview(grove, "http://mt-grove.vercel.app")).toBe(false);
  expect(isProjectPreview(grove, live + ":8443")).toBe(false);
  expect(isProjectPreview(grove, live + ".example")).toBe(false);
  expect(isProjectPreview(mtWww, live)).toBe(false);
});

it.each([
  ["mt-grove", "mt-grove-git-jakef-qa-studio-mangomint.vercel.app"],
  ["mt-highlights", "deploy-preview-16--mt-highlights.netlify.app"],
  ["mt-highlights", "feature-recap--mt-highlights.netlify.app"],
  ["mt-mira-astro", "mt-mira-astro-git-adam-blog-mangomint.vercel.app"],
  ["mt-app", "beta-app.mangomint.com"],
  ["mt-app", "beta6-app.mangomint.com"],
  ["mt-app", "app.pr-emerald-fan-iguana.mangomint.dev"],
  ["mt-app", "app.123abc-feature-test.mangomint.dev"],
  ["mt-app", "app.1a3-feature-test.mangomint.dev"],
])("accepts %s preview host %s", (repo, host) => {
  expect(isProjectPreview("mangomint/" + repo, "https://" + host)).toBe(true);
});

it.each([
  ["mt-grove", "mt-grove-git-main-mangomint.vercel.app"],
  ["mt-grove", "mt-grove-ahs5rr9ti-mangomint.vercel.app"],
  ["mt-highlights", "mt-highlights.netlify.app"],
  ["mt-highlights", "highlights.mangomint.com"],
  ["mt-highlights", "main--mt-highlights.netlify.app"],
  ["mt-highlights", "6b08ee1f4b5ae7454f730a58--mt-highlights.netlify.app"],
  ["mt-highlights", "agent-6b08ee1f4b5ae7454f730a58--mt-highlights.netlify.app"],
  ["mt-mira-astro", "mt-mira-astro-git-main-mangomint.vercel.app"],
  ["mt-mira-astro", "mt-grove-git-jakef-qa-studio-mangomint.vercel.app"],
  ["mt-app", "app.mangomint.com"],
  ["mt-app", "app.1a3-main.mangomint.dev"],
  ["mt-app", "app.1a3-master.mangomint.dev"],
  ["mt-app", "app.xyz-feature-test.mangomint.dev"],
  ["mt-app", "booking.pr-emerald-fan-iguana.mangomint.dev"],
])("refuses %s host %s", (repo, host) => {
  expect(isProjectPreview("mangomint/" + repo, "https://" + host)).toBe(false);
});

it("provides Highlights repo context in the handoff brief", () => {
  expect(projectBrief("mangomint/mt-highlights")).toContain("src/pages/[id].astro");
});
