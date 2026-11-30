import { readFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { database } from "../../src/server/database";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** A Postgres inside the test process, reached through the driver production uses. */
export const startTestDatabase = async () => {
  const db = await PGlite.create();
  await db.exec(await readFile(new URL("../../scripts/dashboard.sql", import.meta.url), "utf8"));
  const port = await freePort();
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 4 });
  await server.start();
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  return async () => {
    await database().end();
    await server.stop();
    await db.close();
  };
};
