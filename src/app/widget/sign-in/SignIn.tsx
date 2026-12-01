"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import GoogleSignIn from "../../sign-in/GoogleSignIn";

type Props = { project: string; target: string; challenge: string; clientId: string; domain: string };

const SignIn = ({ project, target, challenge, clientId, domain }: Props) => {
  const [state, setState] = useState<"checking" | "login" | "error">("checking");
  const busy = useRef(false);
  const finish = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState("checking");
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
  }, [project, target, challenge]);
  useEffect(() => { void finish(); }, [finish]);
  if (state === "login") return <><p>Use your work Google account to enable QA on {new URL(target).host}.</p>
    <GoogleSignIn clientId={clientId} domain={domain} onSignedIn={finish} /></>;
  if (state === "error") return <><p role="alert">Couldn’t open QA Studio. Return to the preview or try again.</p>
    <button onClick={finish}>Try again</button></>;
  return <p role="status">Checking your session…</p>;
};

export default SignIn;
