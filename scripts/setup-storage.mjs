import { realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

const folder = new URL("../migrations/", import.meta.url);

/** Applies each file in migrations/ once, in name order, and returns the names it applied. */
export const migrate = async (db) => {
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  return db.begin(async (tx) => {
    // Two builds at once must not both apply the same file.
    await tx`SELECT pg_advisory_xact_lock(hashtext('qa_migrations'))`;
    await tx`CREATE TABLE IF NOT EXISTS qa_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const applied = new Set((await tx`SELECT name FROM qa_migrations`).map((row) => row.name));
    const pending = files.filter((name) => !applied.has(name));
    for (const name of pending) {
      await tx.unsafe(await readFile(new URL(name, folder), "utf8")).simple();
      await tx`INSERT INTO qa_migrations (name) VALUES (${name})`;
    }
    return pending;
  });
};

const runDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (runDirectly) {
  if (!process.env.DATABASE_URL || !(process.env.VERCEL_ENV === "production" || process.argv.includes("--apply"))) {
    console.log("Storage setup skipped: it runs for production builds, or with --apply.");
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
