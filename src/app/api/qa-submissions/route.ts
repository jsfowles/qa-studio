import { verifyAccess, widgetHeaders } from "../../../server/widget-access";
import { isProjectPreview } from "../../../server/projects";
import { deployedDemoEnabled, parseDemoFeedback, parseProjectFeedback } from "../../../server/demo-feedback";
import { saveDemoFeedback } from "../../../server/demo-storage";
import { maxSubmissionBytes } from "../../../widget/preview-review";
import { sessionUser } from "../../auth";

export const OPTIONS = (request: Request) => {
  const project = new URL(request.url).searchParams.get("project") || "";
  const origin = request.headers.get("origin") || "";
  return isProjectPreview(project, origin) ? new Response(null, { status: 204, headers: widgetHeaders(origin) }) : new Response(null, { status: 403 });
};

export const POST = async (request: Request) => {
  if (!deployedDemoEnabled()) return new Response(null, { status: 404 });
  const url = new URL(request.url);
  const origin = url.origin;
  const source = request.headers.get("origin") || "";
  const project = url.searchParams.get("project");
  const headers = project && isProjectPreview(project, source) ? widgetHeaders(source) : undefined;
  const reply = (status: number, body: object) => Response.json(body, {
    status, headers: { "Cache-Control": "no-store", ...headers },
  });
  let reviewer;
  if (project !== null) {
    if (!headers) return reply(403, { error: "This preview isn’t connected to that project." });
    reviewer = await verifyAccess(request, project, source);
    if (!reviewer) return reply(401, { error: "Sign in to continue." });
  } else {
    if (source !== origin) return reply(403, { error: "Submit from the review sandbox." });
    reviewer = await sessionUser("submission");
    if (!reviewer) return reply(401, { error: "Sign in with Google to submit QA." });
  }
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return reply(415, { error: "Send a QA Studio JSON export." });
  }
  if (Number(request.headers.get("content-length")) > maxSubmissionBytes) {
    return reply(413, { error: "The QA export is too large." });
  }
  const body = await request.arrayBuffer();
  if (body.byteLength > maxSubmissionBytes) return reply(413, { error: "The QA export is too large." });

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return reply(400, { error: "The QA export is invalid JSON." });
  }
  const submission = project
    ? parseProjectFeedback(payload, project, source)
    : parseDemoFeedback(payload, origin);
  if (!submission) return reply(400, { error: "The feedback doesn’t match this review page." });

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return reply(503, { error: "Demo storage is unavailable." });

  try {
    const status = await saveDemoFeedback(submission, reviewer);
    return reply(status === "created" ? 201 : 200, {
      id: submission.id,
      comments: submission.feedback.batch.annotations.length,
    });
  } catch {
    return reply(503, { error: "The demo could not save the submission." });
  }
};
