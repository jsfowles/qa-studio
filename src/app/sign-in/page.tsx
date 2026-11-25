import { getAuthConfig } from "../auth";
import GoogleSignIn from "./GoogleSignIn";

export const dynamic = "force-dynamic";

const SignIn = () => {
  const config = getAuthConfig();

  return (
    <main>
      <h1>QA Studio</h1>
      {config
        ? <GoogleSignIn clientId={config.clientId} domain={config.domain} />
        : <p>Google sign-in is unavailable.</p>}
    </main>
  );
};

export default SignIn;
