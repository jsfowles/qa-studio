"use client";

import { useRef, useState } from "react";
import GoogleSignIn from "@/app/sign-in/GoogleSignIn";
import styles from "./SignIn.module.scss";

type Props = { project: string; target: string; challenge: string; clientId: string; domain: string; signedIn: boolean };

const SignIn = ({ project, target, challenge, clientId, domain, signedIn }: Props) => {
  const [state, setState] = useState<"ready" | "sending" | "login" | "error">(signedIn ? "ready" : "login");
  const busy = useRef(false);
  const finish = async () => {
    if (busy.current) return;
    busy.current = true;
    setState("sending");
    try {
      const dest = new URL(target);
      const params = new URLSearchParams({ project, origin: dest.origin });
      const response = await fetch(`/widget/sign-in/code?${params}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge }),
      });
      if (response.status === 401) { setState("login"); return; }
      if (!response.ok) throw new Error();
      const { code } = await response.json();
      dest.hash = new URLSearchParams({ qaStudioCode: code }).toString();
      location.replace(dest.href);
    } catch { setState("error"); }
    finally { busy.current = false; }
  };
  return <>
    <p>Allow <strong>{new URL(target).host}</strong> to submit QA as you until your sign-in expires.</p>
    {state === "login" ? <GoogleSignIn clientId={clientId} domain={domain} onSignedIn={() => setState("ready")} /> : <>
      {state === "error" && <p role="alert">Couldn’t connect to QA Studio. Your drafts are kept.</p>}
      <button className={styles.submit} onClick={finish} disabled={state === "sending"}>
        {state === "sending" ? "Returning to preview…" : "Submit QA"}
      </button>
    </>}
  </>;
};

export default SignIn;
