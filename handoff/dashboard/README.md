# QA Studio dashboard: build brief

This folder is the hand-off for building the dashboard designed as option A on the [QA Studio dashboard canvas](https://claude.ai/artifact/Nj3xTv8xXUkdcd9XwP2Lgw). The canvas is private, so everything needed is copied here:

- `boards/` has each screen as standalone HTML with inline styles. Open the files in a browser. Links between screens work.
- `screenshots/` has each board rendered at 2x. The phone shots are the desktop boards at 390px wide.

Options B and C on the canvas were not chosen. Ignore them.

## What exists today

- `src/app/dashboard/page.tsx` signs the user in, then lists raw submissions from `qa_demo_submissions` as JSON. It will be replaced.
- `src/app/sign-in/` is the Google sign-in. `src/app/auth.ts` limits the dashboard to one allowed email (`QA_GOOGLE_ALLOWED_EMAIL`) in one Google Workspace domain (`QA_GOOGLE_DOMAIN`).
- `POST /api/qa-submissions` stores a widget export (`feedbackSchema` in `src/widget/model.ts`) in `qa_demo_submissions.feedback`, with screenshots in `qa_demo_screenshots`. The schema is `scripts/demo-schema.sql`. Storage stops at 25 submissions.
- Projects are a hard-coded map in `src/server/widget-access.ts` (`mangomint/mt-www` and its preview origins).
- An export carries `project.id`, `project.name`, `project.previewUrl`, an optional `project.pr` and `project.branch`, a `batch.title`, and the annotations. Each annotation has `comment`, `priority` (high, medium, low), `capture` (the element), `targets` (viewports), an optional `video` link, `marks` and an optional `screenshot`.
- `/Users/jsfowles/Code/personal/qa-studio/docs/mt-www-pr-review.md` covers how mt-www PRs, tickets and preview URLs actually look. It's a local doc in the main checkout and isn't in git.

## Screens

| Board | Route (suggested) | Shows |
|---|---|---|
| `01-projects` | `/dashboard` | One card per project: name, rounds to review, comments, pull requests. Under each card, the PRs with a round to review: title, "Round N · reviewer · date". |
| `02-project` | `/dashboard/[project]` | Project name and the same three counts. Every PR with QA rounds: title, ticket or `#number`, merged date, round count. A filled teal dot and a "Round N to review" pill mark PRs waiting on review. Others get a hollow dot. |
| `03-pull-request` | `/dashboard/[project]/[pr]` | PR title, ticket, merged date and a GitHub link. Rounds, newest first. The open round lists its comments. Collapsed rounds show title, comment count, reviewer and date. The hand-off panel belongs to the open round. |
| `04-pull-request-older-round-open` | same route | Opening an older round collapses the newest one, and the hand-off panel follows. One round is open at a time. |
| `05-project-no-rounds` | `/dashboard/[project]` | Empty state with the widget script tag to copy. |
| `06-hand-off-states` | | The hand-off panel: ready, prompt copied, copy failed. |
| `07-control-states` | | Rest, hover, keyboard focus and disabled for the primary and secondary buttons, round rows and link pills. Rows are never disabled. |
| `08-sign-in`, `09-sign-in-no-access` | `/sign-in` | Restyle the existing sign-in and its "no access" error to match. Keep how sign-in works. |
| `10-projects-phone`, `11-pull-request-phone` | | 390px layouts. The hand-off panel drops below the rounds. |

A comment line shows: a number filled with its priority color, a title, the body, then the priority word with a dot, the element name, the viewport and width, the page path as a link, a "Recording" link when the comment has a video, and a capture thumbnail when it has a screenshot.

The `widget-submit-*` boards show how comments reach the dashboard from the widget: in Drafts, signed out, confirm and send (project, PR from the preview URL, round number), no PR number in the URL, and sent. They are context, and widget work belongs in its own PR. The widget already has a Submit QA button (`onSubmit` in `src/widget/components/ReviewPanel.tsx`).

## Visual rules

- Colors, type, radii and shadows come from the QA Studio design system: `src/styles/_tokens.scss`, included in `Dashboard.module.scss` with `@include tokens.design-tokens`. The boards' hex values match these tokens. Map each hex to its token, never paste hexes.
- The branch `jakef/widget-motion` adds glass, edge, divider, tile, shadow and motion tokens to `_tokens.scss`. The dashboard's glass header, cards and buttons need them, so branch from it.
- Sizes only the dashboard uses (32px page title, 24px project name, 28 to 38px card corners, the 1120px column) stay in the dashboard's own CSS Modules, not in the shared tokens.
- Priority is red, amber, green (`qa-danger`, `qa-warning`, `qa-ok`), and the word always sits beside the dot.
- Icons are Lucide at 16px with a 1.5 stroke. The repo already depends on `lucide-react`.
- Light only.

## Code rules

- Next.js App Router, server components for data, client components only where a screen needs state: round expand and collapse, and the copy buttons.
- New functions are arrow functions, including components.
- Each styled component gets its own colocated CSS Module.
- Reuse what exists before adding: the tokens, `hasSession`, the storage helpers in `src/server/`, `feedbackSchema` and the label helpers in `src/widget/model.ts` (`captureLabel`, `targetLabel`).
- Use sparse comments, and only to explain why.

## Decisions

Jake settled these on November 28, 2026.

1. **PR details come from GitHub, saved at submit.** When a round is submitted, the server looks up the PR by `project.pr` in the project's GitHub repo and stores the title, ticket, merged date and URL. Opening the PR page refreshes them. The ticket is the GROW key in the title (the mt-www PR review doc above lists the formats). The token is a server env var with read access to the repo. If the lookup fails, save the round anyway and show `#number` until a refresh succeeds.
2. **A round is one submission.** Rounds are numbered 1, 2, 3 per project and PR, in the order they were sent. A submission without `project.pr` goes in a "No pull request" group on the project page, styled like a PR row.
3. **The reviewer comes from the widget's sign-in.** The widget already signs reviewers in with Google before they submit. Carry the Google name and email from that sign-in into the widget token (`src/server/widget-access.ts`). Store both on the round and show the first name ("Sam · Nov 24"). Don't trust a name sent in the export body.
4. **A comment's title is its first sentence.** The dashboard splits each `comment` at the first sentence end. The title is that sentence and the body is the rest. A comment that is one sentence has a title and no body. The widget doesn't change.
5. **Copying the hand-off clears "To review".** Copy prompt or Copy JSON records that the round was handed off, and its "To review" pill and the project counts update. Add no new controls.
6. **Tokens come from `jakef/widget-motion`.** Build the dashboard on that branch (commit `de37c2c`), which has the glass, shadow and tile tokens in `src/styles/_tokens.scss`.
7. **Copy prompt is a fixed template plus the round's JSON.** A short instruction block names the project, PR, round number and preview URL, then the round's comments follow as JSON. The template lives in code, with no per-project settings.
8. **The real schema goes in the first PR.** Add tables for projects, pull requests, rounds and comments, and keep screenshots as binary rows keyed by comment. Submissions write to them. Drop the demo tables (`qa_demo_submissions`, `qa_demo_screenshots`) and their 25-row limit. If the `/prototype` sandbox keeps a Submit button, it writes to the new tables as its own project. Keep `qa_widget_codes`, which the widget sign-in uses.
9. **Access is anyone with a mangomint.com Google account.** Drop the single allowed email (`QA_GOOGLE_ALLOWED_EMAIL`) for the dashboard and allow the whole Workspace domain (`QA_GOOGLE_DOMAIN`). Boards `08` and `09` stay as designed. Accounts from other domains get the "no access" screen.

## First PR

- Schema and storage for projects, pull requests, rounds and comments, plus the GitHub lookup at submit.
- The reviewer's name and email recorded through the widget token.
- Screens `01` to `05`, the hand-off panel with its states, the control states and both phone layouts, all reading real data.
- Dashboard access for the whole mangomint.com domain, with the sign-in screens restyled to match `08` and `09`.

Leave the widget's UI alone. The confirm-and-send flow on the `widget-submit-*` boards gets its own PR. Cover round numbering, the first-sentence split and the hand-off state with unit tests. Verify the screens in a headless browser at 1280 and 390, and compare them against `screenshots/`.
