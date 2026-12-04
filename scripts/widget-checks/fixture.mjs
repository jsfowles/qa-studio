import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

export const startFixture = async () => {
  const bundles = new Map(await Promise.all(["/qa-studio.js", "/qa-round.js"].map(async (path) =>
    [path, await readFile(new URL("../../public" + path, import.meta.url))]
  )));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review fixture</title>
<style>body{margin:0;background:#fbfaf8;color:#273144;font:16px system-ui}main{width:min(80vw,1000px);margin:80px auto}article{box-sizing:border-box;height:120px;padding:20px;border:1px solid #ddd;background:white}article+article{margin-top:40px}h1{font-size:22px;margin:0}p{margin:0}body{min-height:1600px}@media(max-width:600px){main{width:calc(100% - 32px);margin-top:40px}}</style></head><body><main><article id="first" tabindex="0"><h1>First block</h1></article><article id="second" tabindex="0"><p>Second block</p></article><section style="margin-top:100px"><h2 id="layout-heading" style="margin:0 0 60px;font-size:32px;line-height:40px"><span id="layout-text" style="position:relative;top:5px">A heading that wraps onto several lines on a narrow screen</span></h2><article id="layout-card">Card</article><h2 style="margin:60px 0"><span id="partial-text">Partial</span> heading text</h2><h2 style="margin:60px 0"><a href="#first"><span id="linked-text">Linked heading text</span></a></h2></section></main><script defer src="/qa-studio.js"></script></body></html>`;
  // Pages under /project/ carry a project tag, and the server stands in for QA Studio.
  const projectHtml = html.replace(
    '<script defer src="/qa-studio.js">',
    '<link rel="icon" href="/project/icon-32.png" sizes="32x32"><link rel="icon" href="/project/icon.svg" type="image/svg+xml"><script defer src="/qa-studio.js" data-project="mangomint/mt-www" data-branch="jakef/grow-130-cards" data-branch-url="https://deploy-preview-1544--mangomint-www.netlify.app" data-deploy="6b08ee1f4b5ae7454f730a58" data-commit="975ab34c7">'
  );
  const previewEmbed = await readFile(new URL("../../sandbox/preview-embed.html", import.meta.url), "utf8");
  const pageSelectedHtml = html.replace('<script defer src="/qa-studio.js"></script>', () => previewEmbed
    .replace("https://qa-studio-fawn.vercel.app", "")
    .replace("<script ", `<script data-branch="feature/embed" data-qa-studio='{"brand":{"name":"Embed test"}}' `));
  const studio = { access: 403, rounds: [], images: [], icons: [], imageStatus: new Map(), owners: new Map(), openRound: null };
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://fixture");
    const json = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const expires = Math.floor(Date.now() / 1000) + 3600;
    if (pathname === "/favicon.ico") return json(204);
    if (pathname === "/project/icon.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="#2b7a88"/></svg>');
    }
    if (pathname === "/api/qa-submissions/icon" && req.method === "PUT") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      studio.icons.push({ authorization: req.headers.authorization, type: req.headers["content-type"], source: searchParams.get("source"), bytes: Buffer.concat(chunks) });
      await studio.iconHold;
      return json(204);
    }
    if (pathname.startsWith("/dashboard/open-with-notes/") && studio.openRound) {
      res.writeHead(303, { Location: studio.openRound(searchParams) });
      res.end();
      return;
    }
    if (pathname === "/api/qa-submissions/access") {
      if (req.method === "POST") return json(200, { token: "test-grant", expires });
      const branchUrl = searchParams.get("branchUrl");
      if (req.headers.authorization) return json(200, { expires });
      return json(studio.access, studio.access === 403 && branchUrl ? { branchUrl } : undefined);
    }
    if (pathname === "/api/qa-submissions" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      studio.rounds.push({ authorization: req.headers.authorization, export: JSON.parse(body) });
      const comments = studio.rounds.at(-1).export.batch.annotations;
      const expanded = comments.some(item => studio.owners.get(item.id) === "b".repeat(64));
      const grouped = new URL(req.url, "http://fixture").searchParams.get("receipts") === "by-comment";
      return json(201, {
        id: (expanded ? "b" : "a").repeat(64), comments: comments.length,
        ...(expanded && grouped ? { rounds: Object.fromEntries(studio.owners) } : {}),
      });
    }
    if (pathname.startsWith("/api/qa-submissions/") && req.method === "PUT") {
      let bytes = 0;
      for await (const chunk of req) bytes += chunk.length;
      studio.images.push({ pathname, type: req.headers["content-type"], bytes });
      return json(studio.imageStatus.get(pathname.split("/").pop()) ?? 204);
    }
    const bundle = bundles.get(pathname);
    res.setHeader("Content-Type", bundle ? "text/javascript" : "text/html");
    res.end(bundle ?? (pathname.startsWith("/project/") ? projectHtml : html));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}/sandbox/`;
  return { server, url, studio, bundles, pageSelectedHtml };
};
