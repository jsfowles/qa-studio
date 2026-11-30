import { readFile } from "node:fs/promises";
import postgres from "postgres";

if (process.env.DATABASE_URL && (process.env.VERCEL_ENV === "production" || process.argv.includes("--apply"))) {
  const db = postgres(process.env.DATABASE_URL, { max: 1 });
  try {
    const schema = await readFile(new URL("./dashboard.sql", import.meta.url), "utf8");
    await db.begin(async tx => { await tx.unsafe(schema).simple(); });
  } finally {
    await db.end();
  }
}
