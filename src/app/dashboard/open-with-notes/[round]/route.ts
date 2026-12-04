import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { sessionUser } from "@/server/auth";
import { isCode } from "@/server/preview-access";
import { finishRoundLaunch, roundDestination, startRoundLaunch } from "@/server/round-view";
import { isRoundId, roundCodeParam, roundLaunchParam, roundParam } from "@/widget/round-view";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const redirectTo = (location: string) => new NextResponse(null, { status: 303, headers: { ...headers, Location: location } });
const cookieName = (launch: string) => `qa-round-launch-${launch}`;
const launchCookie = (request: NextRequest) => ({
  httpOnly: true, sameSite: "lax" as const, secure: request.nextUrl.protocol === "https:", path: request.nextUrl.pathname,
});
type Context = { params: Promise<{ round: string }> };

export const POST = async (request: NextRequest, { params }: Context) => {
  if (request.headers.get("origin") !== request.nextUrl.origin) return new Response(null, { status: 403, headers });
  const user = await sessionUser();
  if (!user) return redirectTo("/sign-in");
  const { round } = await params;
  if (!isRoundId(round)) return new Response(null, { status: 404, headers });
  const destination = await roundDestination(round);
  if (!destination) return new Response(null, { status: 404, headers });
  if (!destination.url) return redirectTo(destination.dashboard);
  const launch = randomBytes(32).toString("base64url");
  const secret = await startRoundLaunch(round, destination.url.origin, launch, user);
  destination.url.searchParams.set(roundParam, round);
  destination.url.searchParams.set(roundLaunchParam, launch);
  const response = redirectTo(destination.url.href);
  response.cookies.set(cookieName(launch), secret, { ...launchCookie(request), maxAge: 120 });
  return response;
};

export const GET = async (request: NextRequest, { params }: Context) => {
  const user = await sessionUser();
  if (!user) return redirectTo("/sign-in");
  const { round } = await params;
  if (!isRoundId(round)) return new Response(null, { status: 404, headers });
  const destination = await roundDestination(round);
  if (!destination) return new Response(null, { status: 404, headers });
  const { searchParams } = request.nextUrl;
  const launch = searchParams.get(roundLaunchParam);
  const challenge = searchParams.get("challenge");
  const referer = URL.parse(request.headers.get("referer") ?? "");
  if (!destination.url || referer?.origin !== destination.url.origin || !isCode(launch) || !isCode(challenge)) {
    return redirectTo(destination.dashboard);
  }
  const secret = request.cookies.get(cookieName(launch))?.value;
  if (!isCode(secret)) return redirectTo(destination.dashboard);
  const code = await finishRoundLaunch(round, destination.url.origin, launch, secret, challenge, user);
  destination.url.searchParams.set(roundParam, round);
  destination.url.searchParams.delete(roundLaunchParam);
  destination.url.hash = code ? new URLSearchParams({ [roundCodeParam]: code }).toString() : "";
  const response = redirectTo(code ? destination.url.href : destination.dashboard);
  response.cookies.set(cookieName(launch), "", { ...launchCookie(request), maxAge: 0 });
  return response;
};
