import { notFound } from "next/navigation";
import { deployedDemoEnabled } from "../../server/demo-feedback";
import { getAuthConfig } from "../auth";
import GoogleSignIn from "./GoogleSignIn";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ for?: string; returnTo?: string }> };

const demoReturn = (value?: string) => {
  const base = "https://qa.invalid";
  const url = typeof value === "string" ? URL.parse(value, base) : null;
  if (url?.origin !== base || url.pathname !== "/prototype") return "/prototype";
  return `${url.pathname}${url.search}${url.hash}`;
};

const SignIn = async ({ searchParams }: Props) => {
  const params = await searchParams;
  const submission = params.for === "demo";
  if (submission && !deployedDemoEnabled()) notFound();

  const returnTo = submission ? demoReturn(params.returnTo) : undefined;
  const config = getAuthConfig(submission ? "submission" : "dashboard");

  return (
    <main>
      <h1>QA Studio</h1>
      {submission && <p>Sign in with Google to submit QA. Your drafts stay in this browser.</p>}
      {config
        ? <GoogleSignIn clientId={config.clientId} domain={config.domain} returnTo={returnTo} />
        : <p>Google sign-in is unavailable.</p>}
      {returnTo && <p><a href={returnTo}>Back to review</a></p>}
    </main>
  );
};

export default SignIn;
