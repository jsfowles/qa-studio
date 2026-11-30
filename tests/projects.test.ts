import { expect, it } from "vitest";
import { isProjectPreview, ticketUrl } from "../src/server/projects";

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

it("links a ticket only for projects that have a tracker", () => {
  expect(ticketUrl(mtWww, "GROW-130")).toBe("https://linear.app/mangomint/issue/GROW-130");
  expect(ticketUrl("someone/else", "GROW-130")).toBeUndefined();
});
