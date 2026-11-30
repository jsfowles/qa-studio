import { realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

const folder = new URL("../migrations/", import.meta.url);

/** Applies each file in migrations/ once, in name order, and returns the names it applied. */
export const migrate = async (db) => {
  // Two builds at once must not both apply the same file, so every step holds the same lock.
  const locked = (work) =>
    db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('qa_migrations'))`;
      return work(tx);
    });
  await locked((tx) => tx`CREATE TABLE IF NOT EXISTS qa_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const applied = [];
  for (const name of (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort()) {
    // One transaction per file, so a file's table locks are released before the next file starts.
    const ran = await locked(async (tx) => {
      const [done] = await tx`SELECT 1 FROM qa_migrations WHERE name = ${name}`;
      if (done) return false;
      await tx.unsafe(await readFile(new URL(name, folder), "utf8")).simple();
      await tx`INSERT INTO qa_migrations (name) VALUES (${name})`;
      return true;
    });
    if (ran) applied.push(name);
  }
  return applied;
};

const runDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (runDirectly) {
  if (!(process.env.VERCEL_ENV === "production" || process.argv.includes("--apply"))) {
    console.log("Storage setup skipped: it runs for production builds, or with --apply.");
  } else if (!process.env.DATABASE_URL) {
    console.log("Storage setup skipped: DATABASE_URL is not set.");
  } else {
    const db = postgres(process.env.DATABASE_URL, { max: 1 });
    try {
      const applied = await migrate(db);
      console.log(applied.length ? `Storage setup applied ${applied.join(", ")}.` : "Storage setup found nothing new to apply.");
    } finally {
      await db.end();
    }
  }
}
