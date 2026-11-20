import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { createServer as createVite } from "vite";
import { getRequestListener } from "@hono/node-server";

const port = Number(process.env.PORT || 4318);
const dataDir = resolve(process.env.QA_DATA_DIR || ".data");
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const secretPath = resolve(dataDir, "local-secrets.json");
let secrets: { session: string; worker: string };
try {
  secrets = JSON.parse(await readFile(secretPath, "utf8"));
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  secrets = {
    session: randomBytes(32).toString("hex"),
    worker: randomBytes(32).toString("hex"),
  };
  await writeFile(secretPath, JSON.stringify(secrets), {
    mode: 0o600,
    flag: "wx",
  });
}
process.env.NODE_ENV ||= "development";
process.env.QA_LOCAL_AUTH ||= "1";
process.env.APP_URL ||= `http://127.0.0.1:${port}`;
process.env.QA_SESSION_SECRET ||= secrets.session;
process.env.QA_WORKER_TOKEN ||= secrets.worker;
process.env.QA_DATA_DIR ||= resolve(dataDir, "workspace");
const { createApp } = await import("../src/server/app");
const app = createApp();
const api = getRequestListener(app.fetch);
const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", process.env.APP_URL);
  if (url.pathname.startsWith("/api/")) {
    api(req, res);
    return;
  }
  if (url.pathname === "/editor.js") {
    try {
      const js = await readFile(resolve("dist/standalone/qa-studio.js"));
      res.writeHead(200, {
        "Content-Type": "text/javascript; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      });
      res.end(js);
    } catch {
      res.writeHead(503, { "Content-Type": "text/plain" });
      res.end("Run npm run build:widget before opening the preview.");
    }
    return;
  }
  vite.middlewares(req, res, () => {
    res.writeHead(404);
    res.end("Not found");
  });
});
const vite = await createVite({
  server: { middlewareMode: true, hmr: false, ws: { server } },
  appType: "spa",
});
server.listen(port, "127.0.0.1", () =>
  console.log(`QA Studio: http://127.0.0.1:${port}`)
);
const stop = async () => {
  await vite.close();
  server.close(() => process.exit(0));
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
