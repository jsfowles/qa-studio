export type Grant = { token: string; expires: number };
type Pending = { verifier: string; url: string; scroll: number };
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

export const widgetSession = (studio: string, project: string) => {
  const endpoint = new URL("/api/qa-submissions/access", studio);
  endpoint.searchParams.set("project", project);
  const key = `qa-studio:access:${studio}:${project}`;
  const pendingKey = key + ":return";
  const exchange = async (code: string, verifier: string): Promise<Grant> => {
    const response = await fetch(endpoint, { method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, verifier }), signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error("Sign-in expired. Please try again.");
    const grant = await response.json() as Grant;
    try { sessionStorage.setItem(key, grant.token); } catch { /* This tab can still review. */ }
    return grant;
  };
  const restore = async (): Promise<Grant | null> => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const code = fragment.get("qaStudioCode");
    if (code && fragment.size === 1) {
      const pending = JSON.parse(sessionStorage.getItem(pendingKey) || "null") as Pending | null;
      sessionStorage.removeItem(pendingKey);
      const url = pending && new URL(pending.url);
      if (!pending || !url || url.origin !== location.origin || url.pathname !== location.pathname) {
        history.replaceState(history.state, "", location.pathname + location.search);
        return null;
      }
      history.replaceState(history.state, "", url.href);
      window.scrollTo(0, pending.scroll);
      return exchange(code, pending.verifier);
    }
    const token = sessionStorage.getItem(key);
    if (!token) return null;
    const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` }, credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!response.ok) { sessionStorage.removeItem(key); return null; }
    return { token, expires: (await response.json()).expires };
  };
  const open = async (signal: AbortSignal, beforeRedirect: () => void): Promise<Grant | null> => {
    const mobile = matchMedia("(max-width: 640px) and (pointer: coarse)").matches;
    const popup = mobile ? null : window.open("about:blank", "_blank");
    try {
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      const login = new URL("/widget/sign-in", studio);
      login.search = new URLSearchParams({ project, target: location.origin + location.pathname, challenge,
        flow: popup ? "popup" : "redirect" }).toString();
      if (signal.aborted) { popup?.close(); return null; }
      if (!popup) {
        beforeRedirect();
        sessionStorage.setItem(pendingKey, JSON.stringify({ verifier, url: location.href, scroll: scrollY }));
        location.assign(login.href);
        return null;
      }
      const code = await new Promise<string | null>((resolve) => {
        const finish = (code: string | null) => {
          window.removeEventListener("message", receive);
          signal.removeEventListener("abort", cancel);
          clearInterval(timer);
          popup.close();
          resolve(code);
        };
        const receive = (e: MessageEvent) => {
          if (e.origin === studio && e.source === popup && e.data?.type === "qa-studio:access" && typeof e.data.code === "string") finish(e.data.code);
        };
        const cancel = () => finish(null);
        const timer = window.setInterval(() => { if (popup.closed) cancel(); }, 450);
        window.addEventListener("message", receive);
        signal.addEventListener("abort", cancel, { once: true });
        popup.location.replace(login.href);
      });
      return code ? exchange(code, verifier) : null;
    } catch (error) { popup?.close(); throw error; }
  };
  return { restore, open };
};
