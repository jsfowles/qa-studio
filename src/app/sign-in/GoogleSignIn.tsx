"use client";

import Script from "next/script";
import { useRef, useState } from "react";

type GoogleIdentity = {
  accounts: {
    id: {
      initialize: (options: {
        client_id: string;
        hd: string;
        callback: (response: { credential: string }) => void;
      }) => void;
      renderButton: (element: HTMLElement, options: { theme: "outline" }) => void;
    };
  };
};

type Props = {
  clientId: string;
  domain: string;
  returnTo?: string;
  onSignedIn?: () => void;
};

const GoogleSignIn = ({ clientId, domain, returnTo, onSignedIn }: Props) => {
  const button = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");

  const signIn = async ({ credential }: { credential: string }) => {
    setError("");
    const endpoint = returnTo || onSignedIn ? "/api/auth/google?scope=submission" : "/api/auth/google";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential }),
    }).catch(() => null);

    if (response?.ok) {
      if (onSignedIn) onSignedIn();
      else window.location.replace(returnTo ?? "/dashboard");
    } else {
      setError(response?.status === 401
        ? "This Google account does not have access to QA Studio."
        : "Could not sign in. Try again.");
    }
  };

  const renderButton = () => {
    const google = (window as Window & { google?: GoogleIdentity }).google;
    if (!google || !button.current) {
      setError("Could not load Google sign-in. Refresh to try again.");
      return;
    }
    google.accounts.id.initialize({ client_id: clientId, hd: domain, callback: signIn });
    google.accounts.id.renderButton(button.current, { theme: "outline" });
  };

  return (
    <>
      <div ref={button} />
      {error && <p role="alert">{error}</p>}
      <Script
        src="https://accounts.google.com/gsi/client"
        onReady={renderButton}
        onError={() => setError("Could not load Google sign-in. Refresh to try again.")}
      />
    </>
  );
};

export default GoogleSignIn;
