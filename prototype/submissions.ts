import { randomUUID } from "node:crypto";
import { link, mkdir, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { feedbackFileLimit } from "../src/widget/model.ts";
import { parseDemoFeedback } from "../src/server/demo-feedback.ts";

const directory = join(tmpdir(), "qa-studio-demo-submissions");

export const receiveSubmission = async (request: IncomingMessage, response: ServerResponse) => {
  const send = (status: number, body: object) => {
    response.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(body));
  };

  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return send(405, { error: "Use POST to submit feedback." });
  }

  const host = request.headers.host ?? "";
  const origin = `http://${host}`;
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) || request.headers.origin !== origin) {
    return send(403, { error: "Submit from the local review sandbox." });
  }
  if (request.headers["content-type"] !== "application/json") {
    return send(415, { error: "Send a QA Studio JSON export." });
  }
  const size = Number(request.headers["content-length"]);
  if (!Number.isSafeInteger(size) || size < 1) {
    return send(400, { error: "The QA export is empty or missing its length." });
  }
  if (size > feedbackFileLimit) {
    return send(413, { error: "The QA export is too large." });
  }

  let payload: unknown;
  try {
    payload = JSON.parse((await buffer(request)).toString("utf8"));
  } catch {
    return send(400, { error: "The QA export is invalid JSON." });
  }
  const submission = parseDemoFeedback(payload, origin);
  if (!submission) return send(400, { error: "Use feedback captured in the local review sandbox." });

  const { id, feedback } = submission;
  const tempFile = join(directory, `${randomUUID()}.tmp`);
  const saved = { id, comments: feedback.batch.annotations.length };
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(tempFile, JSON.stringify(feedback, null, 2), { mode: 0o600, flag: "wx" });
    const status = await link(tempFile, join(directory, `${id}.json`)).then(() => 201, (error) => {
      if (error?.code === "EEXIST") return 200;
      throw error;
    });
    return send(status, saved);
  } catch {
    return send(500, { error: "The demo could not save the submission." });
  } finally {
    await rm(tempFile, { force: true }).catch(() => {});
  }
};
