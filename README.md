# QA Studio

A white-label package for reviewing real website previews in React, Gatsby, Astro, or plain HTML. Add comments, priorities, arrows, drawings, measurements, and optional images. Copy JSON includes the page, breakpoint, element, CSS, and markup for review before an agent makes changes.

The package is built locally. It has not been published to a registry yet.

## Central workspace

Run `npm run dev` and open `http://127.0.0.1:4318/` for the local Review desk and API. It opens with a local review session. To use an existing local round fixture, add `?sample=1`.

If you already have a local review fixture at `prototype/rounds.json`, the development inbox uses it at `/`. Leave off the fixture to use the local API by default. Review exports, preview playback URLs, and the retired editor prototype stay outside Git and release builds.

Connect the widget in a preview layout:

```jsx
<QAStudio studio={{ url: "https://qa.example.com", project: "PROJECT_ID" }} />
```

The Astro adapter accepts the same `studio` option. Standalone scripts include it inside `data-qa-studio`. Without `studio`, Submit QA copies one round as JSON, saves it under Submitted rounds, and clears only those exact comments. The next submission starts a new numbered round. Copy a saved round again without reopening its comments. Clipboard or archive failures keep drafts; blocked clipboard access offers manual copy before finishing. This local workflow does not send to the central workspace.

Build the Chrome extension with `VITE_QA_EXTENSION_STUDIO_URL=https://qa.example.com npm run build:extension` and load `dist/chrome-extension` in Chrome. Register preview URLs on their Studio projects. When the reviewer connects, the protected Studio window prefers a matching page path, then falls back to projects that allow the preview origin. If several projects match, the reviewer picks one. One install works across registered previews. Each extension submission uses the current page’s drafts. Projects pinned to a build revision still need the site-installed widget to record the deployed revision.

A connected reviewer uses Comment, then Submit QA. The widget collects saved comments across pages on the same preview origin and project. Connection grants stay scoped to that project and origin. A submitted round is immutable; retrying the same submission returns the original round. New submissions become new rounds.

### Inline submissions with a verified email

The inbox and widget submissions use the same Studio project and private storage. Install the widget with the Studio URL and project ID shown above. Keep Vercel Authentication on for all Studio deployments.

Select **Connect to QA Studio** before reviewing. Sign in with your company account. Production currently uses Google. On another website, choose **Connect preview**. The window closes when the widget receives permission to submit. The sandbox on Studio's own domain can reuse your existing sign-in directly.

**Submit QA** saves the round with the verified account email. The widget shows **Round submitted** after it confirms the saved round in private storage. A lost connection leaves the drafts available to reconnect and retry.

The central reviewer opens a round, checks comments and evidence, and approves it. Copy JSON becomes available after approval. Approval does not start an agent. Notifications and automatic agents are outside this build.

Open in window moves the widget controls into a separate window while element selection, markup, and capture continue on the original page. Closing that window returns the controls to the page. Gap is under Tools. Import JSON stays removed.

### Older installations

A widget configured with an explicit `studio.submitUrl` or `studio.authenticatedSubmitUrl` still uses that endpoint. To migrate an existing installation, update the widget and remove that URL. The widget will use `studio.url` for submissions.

Live replay uses the project's saved HTTPS preview URL when every comment matches its origin and path. The preview page must allow the Studio origin to frame it and load the playback script inside the iframe. If it cannot connect, Studio shows the saved evidence.

### Storage

Local development saves private JSON files under `.data/workspace/rounds`. The central app does not need a database. Hosted configuration uses a private Vercel Blob store through the server-only `BLOB_READ_WRITE_TOKEN` value. Submitted round files never change; approvals are separate files. Conditional writes protect each project's round index from concurrent updates.

The old SQL/worker experiment remains available only when explicitly configured. It is not required for the central workspace and does not run by default.

### Vercel setup

Use the existing Vercel project for the inbox and submissions. Keep Vercel Authentication enabled for all deployments. Connect its private Blob store and set `APP_URL`, `QA_SESSION_SECRET`, and `BLOB_READ_WRITE_TOKEN`.

Google is the default hosted sign-in. Configure `QA_GOOGLE_CLIENT_ID`, `QA_GOOGLE_DOMAIN`, and `QA_REVIEWERS`. Register the exact Studio origin with the Google web client. Users with deployment access and a verified account in the configured domain can submit. The addresses in `QA_REVIEWERS` can approve.

To test Sign in with Vercel separately, configure a sign-in client with `openid`, `email`, `profile`, and `client_secret_post`. Register the exact callback at `APP_URL` plus `/api/auth/vercel/callback`. In the test environment, set `QA_AUTH_MODE=vercel-oauth`, `QA_VERCEL_CLIENT_ID`, `QA_VERCEL_CLIENT_SECRET`, and `QA_VERCEL_DOMAIN`. Verify an actual submission with a work account before changing production. [Vercel registration guide](https://vercel.com/docs/sign-in-with-vercel/manage-from-dashboard)

Saved rounds keep their original authors. Reviewers can read historical rounds. An author signing in through Vercel receives a distinct identity, even with the same email.

### Archiving rounds after PR merges

Configure `QA_GITHUB_REPOS` with comma-separated GitHub `owner/repo` pairs. Use a server-only `QA_GITHUB_TOKEN` with read access to pull requests in those repositories. Set `CRON_SECRET` to a random secret of at least 32 characters.

The production schedule checks GitHub daily at 06:00 UTC. It looks for one PR in the project's repository whose description links to the round's Linear issue. When GitHub confirms the merge, rounds submitted before the merge leave the active desk. Ambiguous matches stay active.

Saved round links still open the original feedback. A reviewer can choose **Restore to desk** to keep the round active after that merge.

## Preview trial without a registry

```bash
npm run build:standalone
```

Copy `dist/standalone/qa-studio.js` to the website's static assets and add a preview-only deferred script tag. The script includes React and handles navigation, capture, and export itself. No package install, script host, authentication, or running Mac is needed. Keep this temporary compiled artifact separate from the package install below.

## React and Gatsby

Build a local archive with `npm pack`, then install it in the site being reviewed:

```bash
npm install ./qa-studio-0.1.0-rc.3.tgz
```

```jsx
import { QAStudio } from "qa-studio";

function App() {
  return (
    <>
      <Website />
      <QAStudio enabled={isPreview} />
    </>
  );
}
```

Use your app's existing preview flag for `isPreview`. Mount the component once near the app root. The component loads the review UI only when enabled, handles client navigation internally, and removes its UI and listeners on unmount. It renders nothing during server rendering. Next.js can import its client entry from a layout. React and React DOM are peer dependencies, so the package uses the app's React runtime.

The website needs no loader function, script host, environment URL, API endpoint, repository, PR, or branch settings. Netlify and Vercel bundle the installed package with the website. People reviewing the preview install nothing.

## Astro

Astro uses the same widget with a self-contained browser script. It needs no React integration or React peer dependencies.

```astro
---
import QAStudio from "qa-studio/astro";
---
<QAStudio enabled={isPreview} />
```

Use your site's preview flag for `isPreview`. Add the component once in the shared layout. Disabled pages render no script tag. The adapter handles Astro ClientRouter navigation, including leaving a page where feedback is enabled.

## Branding

Branding is optional. React, Gatsby, and Astro accept the same props:

```jsx
<QAStudio
  enabled={isPreview}
  brand={{
    name: "Design review",
    logo: "/review-logo.svg",
    accent: "#6B3DE5",
  }}
/>
```

`name` changes the panel, launcher, accessible labels, and project name in JSON. It supports up to 160 characters. `logo` replaces the comment icon. `accent` accepts a six-digit hex color for primary buttons and the launcher. Text switches between black and white for contrast. Priority buttons keep their green, yellow, and red meanings.

The default name is QA Studio. The UI has no company branding or vendor footer. The widget uses its own Shadow DOM styles, so it does not require the host site's fonts, CSS, or design system. Branding does not change draft storage or the portable JSON format.

## Standalone script

Build or copy `dist/standalone/qa-studio.js` into a site's public assets. Include it only on previews:

```html
<script
  defer
  src="/qa-studio.js"
  data-qa-studio='{"brand":{"name":"Design review","accent":"#6B3DE5"}}'
></script>
```

The script includes React. It works without a framework or a feedback server. The optional `data-qa-studio` object accepts `brand` and `breakpoints`. Keep the original script as a classic deferred script, not a module, so it can read its own settings.

## Review

1. Select an element and write a comment.
2. Choose Low, Medium, or High.
3. Choose the target sizes, then add arrows, lines, circles, drawings, images, or a recording link.
4. Save comments and choose Submit QA.
5. Send the JSON to the developer for approval before an agent starts.

Drafts stay in the reviewer's browser. Submit QA includes current comments across saved pages on the same preview. It keeps a local round archive before clearing those comments. The JSON has no Git metadata. Page URLs and breakpoint evidence identify the context. The developer chooses the code checkout when requesting fixes. No sign-in, inbox, MCP, feedback server, or running Mac is required.

Each comment keeps its original capture and has separate Mobile, Tablet, and Desktop target checkboxes. Select more than one size when needed. Specific widths optionally narrows those targets using inclusive minimum and maximum widths. Blank bounds have no limit. Captured viewport dimensions and CSS remain unchanged as evidence.

Pins appear only within a comment's selected sizes and width range. The Pins toggle hides numbered markers without removing comments or drawings. Its preference stays in the browser. Phones start with the panel collapsed; the open panel uses at most 48% of the viewport height.

Arrow and line endpoints follow their selected page elements when the layout changes. Drawings and circles follow the comment's selected element. These are element-relative anchors, not a historical screenshot or a word-by-word text match. If an anchored element disappears, its markup is hidden rather than placed on another element. Original coordinates and anchors remain in the export. Hold Shift to constrain lines and arrows to 45-degree steps or make a perfect circle.

Attachments accepts PNG, JPEG, and WebP uploads, or Capture element creates a DOM rendering. A visible thumbnail confirms the attachment. Images are resized for portable JSON. Recording link accepts an HTTP or HTTPS recording URL, such as a Loom link; it does not record or upload video. Remove comment lives inside Edit, and Undo restores the last removed comment in the current page session.

## Breakpoints

Defaults are Mobile below 768px, Tablet below 1100px, and Desktop from 1100px. Override the three contiguous scopes when a website uses different ranges:

```jsx
<QAStudio enabled={isPreview} breakpoints={breakpoints} />
```

Gap replaces the automatic spacing inspector. Select two elements to see their horizontal or vertical edge gap in CSS pixels. Comment attaches the measured gap to a new note. Reset starts a new pair; selecting another element after a completed pair also starts a new pair. Escape or the close button exits. Overlapping bounds are identified without inventing a gap. Gap does not edit the website's layout.

## Local sandbox

```bash
npm run dev:widget
```

Open `http://127.0.0.1:4319/prototype/` to work on the real widget against a neutral responsive page. Source edits update the preview. It uses browser drafts and Submit QA without the inbox, sign-in, or another website.

## Build and test

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run build
```

```bash
npm run test:widget
```

```bash
npm pack
```

`test:widget` runs the built standalone widget in headless Chrome and WebKit on a deterministic responsive fixture. It checks resize anchors, target ranges, shapes, attachments, video links, deletion recovery, gap selection, pin visibility, and mobile panel size.

Packing builds the React ESM entry, public TypeScript declarations, Astro wrapper, and standalone script. The archive includes these browser files, this README, and package metadata. It excludes backend code, tests, local data, secrets, and research prototypes. A local `.tgz` can be installed for a trial before registry publication.

## Source

| Path | Owns |
| --- | --- |
| `src/widget/` | React and Astro entry points, the standalone widget, browser capture, and widget styles |
| `src/app/` | The inbox and its styles |
| `src/server/` | Studio routes, authentication, and round storage |
| `src/shared/` | Data shapes, validation, and markup used by both the widget and the inbox |
| `api/` | The Vercel function entry point |
| `prototype/` | The local widget sandbox and optional review playback |
| `scripts/` and `tests/` | Development commands, browser checks, and server tests |

The optional SQL worker lives in `scripts/worker.ts`. The central workspace uses private JSON storage by default.

The compact panel design follows [unslop by Damir Sokolovsky](https://heydamir.design/unslop), CC BY 4.0.

The source repository is [jsfowles/qa-studio](https://github.com/jsfowles/qa-studio). The package has no fixed registry or organization settings. `qa-studio` is the local package name; availability of that name on npm has not been checked. Registry publication requires separate approval.
