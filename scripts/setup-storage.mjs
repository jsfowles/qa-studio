import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

const folder = new URL("../migrations/", import.meta.url);

/** Applies each file in migrations/ once, in name order. */
export const migrate = async (db) => {
  await db`CREATE TABLE IF NOT EXISTS qa_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    await db.begin(async (tx) => {
      // Two builds at once must not both apply the same file.
      await tx`LOCK TABLE qa_migrations IN EXCLUSIVE MODE`;
      const [applied] = await tx`SELECT 1 FROM qa_migrations WHERE name = ${name}`;
      if (applied) return;
      await tx.unsafe(await readFile(new URL(name, folder), "utf8")).simple();
      await tx`INSERT INTO qa_migrations (name) VALUES (${name})`;
    });
  }
};

const runDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (runDirectly && process.env.DATABASE_URL && (process.env.VERCEL_ENV === "production" || process.argv.includes("--apply"))) {
  const db = postgres(process.env.DATABASE_URL, { max: 1 });
  try {
    await migrate(db);
  } finally {
    await db.end();
  }
}
