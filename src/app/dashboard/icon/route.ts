import { hasSession } from "@/server/auth";
import { getProjectIcon } from "@/server/dashboard";

export const GET = async (request: Request) => {
  if (!(await hasSession())) return new Response(null, { status: 401 });
  const project = new URL(request.url).searchParams.get("project");
  if (!project || project.includes("\0")) return new Response(null, { status: 404 });
  const icon = await getProjectIcon(project);
  if (!icon) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(icon), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
