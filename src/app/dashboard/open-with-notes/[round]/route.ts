import { sessionUser } from "@/server/auth";
import { isCode } from "@/server/preview-access";
import { issueRoundHandoff, roundDestination } from "@/server/round-view";
import { isRoundId, roundCodeParam, roundParam } from "@/widget/round-view";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const redirectTo = (location: string) => new Response(null, { status: 303, headers: { ...headers, Location: location } });

export const GET = async (request: Request, { params }: { params: Promise<{ round: string }> }) => {
  const user = await sessionUser();
  if (!user) return redirectTo("/sign-in");
  const { round } = await params;
  if (!isRoundId(round)) return new Response(null, { status: 404, headers });
  const destination = await roundDestination(round);
  if (!destination) return new Response(null, { status: 404, headers });
  if (!destination.url) return redirectTo(destination.dashboard);
  destination.url.searchParams.set(roundParam, round);

  const challenge = new URL(request.url).searchParams.get("challenge");
  if (challenge !== null) {
    const referer = URL.parse(request.headers.get("referer") ?? "");
    if (referer?.origin !== destination.url.origin || !isCode(challenge)) {
      return redirectTo(destination.dashboard);
    }
    const code = await issueRoundHandoff(round, destination.url.origin, challenge, user.expires);
    if (!code) return redirectTo(destination.dashboard);
    destination.url.hash = new URLSearchParams({ [roundCodeParam]: code }).toString();
  }
  return redirectTo(destination.url.href);
};
