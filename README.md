# QA Studio widget

Add comments to a site preview, then open **Drafts** and choose **Copy JSON** to copy the feedback to your clipboard. Use **View JSON** in the three-dot menu to inspect or copy the export separately. The JSON includes a readable QA prompt with the page, element selector, captured viewport and breakpoint, and any attached evidence. Drafts stay in the browser. Add a recording link from the comment’s Attach menu to include it in Copy JSON.

## Embed in a web preview

Add the public script once in the site's preview layout.

```html
<script defer src="https://qa-studio-fawn.vercel.app/qa-studio.js" data-project="mangomint/mt-www"></script>
```

With `data-project`, the Drafts panel adds **Submit QA**. A reviewer comments and copies JSON without signing in, and signs in with their work Google account the first time they submit. QA Studio accepts rounds only from the preview hosts listed for the project in `src/server/projects.ts`. Add `data-branch-url` with the allowed HTTPS branch-preview origin to offer a link to the same page when a deployment is unsupported. On Vercel, prefix `VERCEL_BRANCH_URL` with `https://`. Saved drafts can still be copied as JSON. Add `data-branch` so a round can be matched to its pull request and show who opened it, and `data-deploy` and `data-commit` to record which build was reviewed. Without `data-project`, the widget copies JSON and has no Submit button.

To load only the viewer on saved-round links, replace the tag above with the [page-selected embed snippet](sandbox/preview-embed.html) just before `</body>` in the preview layout. Keep your existing `data-project`, build metadata, and `data-qa-studio` settings on its opening tag. Use your site's inline-script nonce if required. Regular previews load the comment widget. If the viewer download fails, the snippet opens the comment widget.

Use HTTPS or localhost for clipboard access. Run `npm run dev` and open `/sandbox/` to try the widget locally.

## Dashboard

For local development, run `npm ci` and `npm run dev:dashboard`, then open
`http://localhost:3000/dashboard`. Copy `.env.example` to `.env.local` and configure:

- `QA_GOOGLE_CLIENT_ID` and `QA_GOOGLE_DOMAIN` for the existing Google Workspace sign-in.
- `DATABASE_URL` for the Neon branch serving this environment. Schema changes are the numbered files in `migrations/`. The Vercel production build applies them, and `node scripts/setup-storage.mjs --apply` applies them elsewhere.
- Optional `QA_GITHUB_TOKEN` gives the server read access to PR titles and merge dates.
- `QA_SESSION_SECRET` for the signed session cookie. Use a random secret, for example from `openssl rand -hex 32`.
- Optional `QA_AGENT_TOKEN` lets a coding agent read rounds and check comments off. Use a random secret of 32 characters or more. Without it the agent tools refuse every request.

Authorize the dashboard's origins in the Google OAuth client's JavaScript origins.
Set the same variable names in Vercel for the hosted dashboard. The dashboard
checks the session on the server. The Vercel build produces a public
`/qa-studio.js` on the existing production domain.

## Slack notifications

To send new round notifications to private `#qa-studio` in the Mangomint workspace:

1. Open [Slack apps](https://api.slack.com/apps) as a member of the channel. Create or open the QA Studio app in the Mangomint workspace.
2. Under **Incoming Webhooks**, turn on **Activate Incoming Webhooks**. Select **Add New Webhook to Workspace**, choose private `#qa-studio`, and authorize it. If the workspace requires app approval, request it through Slack.
3. In the QA Studio Vercel project's **Environment Variables**, add `QA_SLACK_WEBHOOK_URL` as a **Secret** for **Production** only. Paste the URL from Slack directly into Vercel.
4. Add `QA_DASHBOARD_ORIGIN` as a **Config** variable for **Production** with the value `https://qa-studio-fawn.vercel.app`. Deploy the code and settings together.

The submission post includes the reviewer, project, round number, comment count, any linked ticket or PR, and excerpts from up to five comments, highest priority first. Slack also posts when a reviewer confirms handoff and when the round has both a confirmed handoff and an agent check-off for every comment. Each post links to the round in the dashboard. If you sign in from the link, reopen it in Slack to go straight to the round. Each event gets one delivery attempt. The round stays saved if Slack cannot be reached. Delivery is disabled when `QA_SLACK_WEBHOOK_URL` is empty.

## Agent check-offs

A coding agent can read a round and mark comments done through an MCP server at `/api/mcp`. It has two tools: `get_round` returns the round and the state of each comment, and `check_off_comments` marks done the comments whose fix the agent saw pass on a preview. Each check-off saves the page tested, the viewport and what the agent observed. Comments the agent leaves out stay open, and a reviewer can reopen a done comment from the dashboard.

For Codex, add the server to `~/.codex/config.toml` and set `QA_STUDIO_AGENT_TOKEN` to the value of `QA_AGENT_TOKEN` in the shell that starts Codex:

```toml
[mcp_servers.qa-studio]
url = "https://<dashboard host>/api/mcp"
bearer_token_env_var = "QA_STUDIO_AGENT_TOKEN"
```

The prompt copied from the dashboard names the round's id for these tools.

## Deploying

Deploy from a clean `main` in this checkout, so production always matches the repo. The Vercel build compiles the widget, builds the app, and applies any new files in `migrations/`.

Build a production deployment without switching the live domain to it:

```bash
vercel deploy --prod --skip-domain
```

Check the URL it prints, then make it live:

```bash
vercel promote <deployment-url>
```

To undo a release, promote the previous deployment the same way. `vercel ls --prod` lists them.
