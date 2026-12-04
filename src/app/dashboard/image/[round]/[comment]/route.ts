import { hasImagePass, hasSession } from "@/server/auth";
import { getScreenshot } from "@/server/screenshots";
import { isCommentId } from "@/widget/round-view";

export const GET = async (
  request: Request,
  { params }: { params: Promise<{ round: string; comment: string }> }
) => {
  const { round, comment } = await params;
  // A hand-off prompt links to its round's images with a pass, so a coding agent can fetch them.
  const pass = new URL(request.url).searchParams.get("pass");
  if (!(await hasImagePass(pass, round)) && !(await hasSession())) return new Response(null, { status: 401 });
  if (!isCommentId(comment)) return new Response(null, { status: 404 });
  const row = await getScreenshot(round, comment);
  if (!row) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(row.image), {
    headers: {
      "Content-Type": row.content_type,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
