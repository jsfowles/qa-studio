import { MessageSquare } from "lucide-react";
import { getAuthConfig } from "../../server/auth";
import styles from "./SignIn.module.scss";
import GoogleSignIn from "./GoogleSignIn";

export const dynamic = "force-dynamic";

const SignIn = () => {
  const config = getAuthConfig();

  return (
    <main className={styles.signIn}>
      <section>
        <span className={styles.brand}>
          <MessageSquare size={20} />
        </span>
        <div>
          <h1>Sign in to QA Studio</h1>
          <p>Use your Mangomint Google account to see QA rounds.</p>
        </div>
        {config ? (
          <GoogleSignIn
            dashboard
            clientId={config.clientId}
            domain={config.domain}
          />
        ) : (
          <p>Google sign-in is unavailable.</p>
        )}
      </section>
    </main>
  );
};

export default SignIn;
