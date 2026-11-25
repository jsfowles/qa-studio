# QA Studio widget

Add comments to a site preview, then open **Drafts** and choose **Copy JSON** to copy the feedback to your clipboard. Use **View JSON** in the three-dot menu to inspect or copy the export separately. The JSON includes a readable QA prompt with the page, element selector, captured viewport and breakpoint, and any attached evidence. Drafts stay in the browser. Add a recording link from the comment’s Attach menu to include it in Copy JSON.

## Embed in a web preview

Add the public script to the preview page.

```html
<script defer src="https://qa-studio-fawn.vercel.app/qa-studio.js"></script>
```

Use the same script in each browser preview. It bundles its own React runtime and mounts in a shadow root, so the host does not need to import React or share its styles. Add the tag once to the preview's HTML document or framework layout. For `mt-api`, embed it in the browser page used to exercise the API.

To identify a preview in the widget and exported JSON, set a name on the same tag.

```html
<script defer src="https://qa-studio-fawn.vercel.app/qa-studio.js" data-qa-studio='{"brand":{"name":"GROW-178 QA"}}'></script>
```

Use HTTPS or localhost for clipboard access. Run `npm run dev` and open `/prototype/` to try the widget locally.

## Dashboard

For local development, run `npm ci` and `npm run dev:dashboard`, then open
`http://localhost:3000/dashboard`. Copy `.env.example` to `.env.local` and configure:

- `QA_GOOGLE_CLIENT_ID` and `QA_GOOGLE_DOMAIN` for the existing Google Workspace sign-in.
- `QA_GOOGLE_ALLOWED_EMAIL` for the single account allowed into the dashboard.
- `QA_SESSION_SECRET` for the signed session cookie. Use a random secret, for example from `openssl rand -hex 32`.

Authorize the dashboard's origins in the Google OAuth client's JavaScript origins.
Set the same variable names in Vercel for the hosted dashboard. The dashboard
checks the session on the server. The Vercel build produces a public
`/qa-studio.js` on the existing production domain.
