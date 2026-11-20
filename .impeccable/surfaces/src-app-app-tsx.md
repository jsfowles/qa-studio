---
version: 1
slug: "src-app-app-tsx"
primary_target: "src/app/App.tsx"
related_targets: ["src/app/app.css"]
---

# Central workspace

## Direction contract

THESIS: Finished QA leads. The home view lists submitted rounds across projects. Project navigation narrows the work without turning each project into a separate application.

OWN-WORLD: Extend the existing white-and-ink interface. Reuse the system sans, quiet borders, native fields, rounded controls, priority colors, status labels, and existing evidence components. No illustrations or decorative metrics.

STORY: A reviewer sees what arrived, opens a round, reads comments and captured evidence, approves it, and copies JSON for an agent. Project creation is an inline form. No notification or automatic agent controls.

FIRST VIEWPORT: A 248px project sidebar, a compact breadcrumb, a left-aligned heading, filters, search, and aligned round rows. Round title, project, priority counts, author/date, and status form a stable reading order. Small screens stack row metadata and keep the same navigation links.

FORM: Rounds-first workspace, explicitly chosen by the user. Incumbent visual world. Code-led Operate surface. seed: none (user-pinned)

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Prototype review flow

The round opens a live page beside its JSON comments. Mira and Website TOC use the same viewer. The prototype relays the actual Vercel and Netlify deployments on loopback, preserving the page's scripts, fonts, images, and content. The TOC relay permits only the local dashboard to frame its HTML copy; public preview protection stays unchanged. It adds a read-only overlay. Original exports remain separate and unchanged. Missing selectors show Element changed.

Keep the established system sans. Page titles use 24px/1.25 at weight 500. Comment text uses 14px/1.5; scope, counts, and priority labels use 12px. Preserve quiet white-and-ink surfaces. Green, amber, and red carry priority. No extra font assets or decorative motion.

First use selects a real marked comment that applies to the starting viewport. The selected row stays visible in its own list. One dismissible hint teaches comment selection. Phones show a native comment selector and the full selected comment instead of a cropped rail. The site itself stays live and scrollable. Approvals in this prototype reset on reload.

Verification: direct hosted/relay pricing comparison, complete Chrome/WebKit round replay, zero QA draft-storage writes, responsive first-use checks, and an independent read-only review. This remains a local prototype, not a hosted release.
