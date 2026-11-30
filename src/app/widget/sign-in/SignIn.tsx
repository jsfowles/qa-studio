"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import GoogleSignIn from "../../sign-in/GoogleSignIn";

type Props = { project: string; target: string; challenge: string; redirect: boolean; clientId: string; domain: string };

const SignIn = ({ project, target, challenge, redirect, clientId, domain }: Props) => {
  const [state, setState] = useState<"checking" | "login" | "done" | "error">("checking");
  const busy = useRef(false);
  const finish = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState("checking");
    try {
      const dest = new URL(target);
      const params = new URLSearchParams({ project, origin: dest.origin });
      const requestCode = (path: string) => fetch(`${path}?${params}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge }),
      });
      let response = await requestCode("/api/qa-submissions/access");
      if (response.status === 401) response = await requestCode("/dashboard/widget-access");
      if (response.status === 401) { setState("login"); return; }
      if (!response.ok) throw new Error();
      const { code } = await response.json();
      if (redirect) {
        dest.hash = new URLSearchParams({ qaStudioCode: code }).toString();
        location.replace(dest.href);
      } else {
        if (!window.opener || window.opener.closed) throw new Error();
        window.opener.postMessage({ type: "qa-studio:access", code }, dest.origin);
        setState("done");
      }
    } catch { setState("error"); }
    finally { busy.current = false; }
  }, [project, target, challenge, redirect]);
  useEffect(() => { void finish(); }, [finish]);
  if (state === "login") return <><p>Use your work Google account to enable QA on {new URL(target).host}.</p>
    <GoogleSignIn clientId={clientId} domain={domain} onSignedIn={finish} /></>;
  if (state === "error") return <><p role="alert">Couldn’t open QA Studio. Return to the preview or try again.</p>
    <button onClick={finish}>Try again</button></>;
  return <p role="status">{state === "done" ? "You can return to your preview." : "Checking your session…"}</p>;
};

export default SignIn;
