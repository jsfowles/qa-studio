import { roundRequestLimit, type Annotation } from "./model";

type Grant = { token: string; expires: number };
type Pending = { verifier: string; url: string; scroll: number };

export type ProjectConnection = {
  project: { id: string; pr?: string; branch?: string; deploy?: string; commit?: string };
  /**
   * Sends a round to the project, signing the reviewer in first when needed.
   * "left" means the page is on its way to sign-in and will come back.
   * `beforeLeaving` runs just before that, and throws to keep the reviewer on the page.
   */
  send(round: { text: string; annotations: Annotation[] }, beforeLeaving: () => void): Promise<"sent" | "left">;
  /** Reported once, on the page load that comes back from the sign-in a send started. */
  returnedFromSignIn(): Promise<"signed-in" | "failed" | null>;
};

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** The link between a preview page and its project in QA Studio. */
export const connectProject = (studio: string, project: ProjectConnection["project"]): ProjectConnection => {
  const endpoint = (path: string) => {
    const url = new URL(path, studio);
    url.searchParams.set("project", project.id);
    return url;
  };
  const access = endpoint("/api/qa-submissions/access");
  const key = `qa-studio:access:${studio}:${project.id}`;
  const pendingKey = key + ":return";
  const notConnected = () => new Error(`This preview isn’t connected to ${project.id}. Copy JSON instead.`);
  let grant: Grant | null = null;
  let signInResult: "signed-in" | "failed" | null = null;
  // Guards against bouncing to sign-in again when a fresh grant is refused.
  let justSignedIn = false;

  const remember = (next: Grant) => {
    grant = next;
    try { sessionStorage.setItem(key, next.token); } catch { /* This tab can still send. */ }
  };
  const forget = () => {
    grant = null;
    try { sessionStorage.removeItem(key); } catch { /* Nothing was kept. */ }
  };

  // Runs once per page load: finishes a sign-in that left from this page, or picks up this tab's grant.
  const restored = (async () => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const code = fragment.get("qaStudioCode");
    if (code && fragment.size === 1) {
      const pending = JSON.parse(sessionStorage.getItem(pendingKey) || "null") as Pending | null;
      sessionStorage.removeItem(pendingKey);
      const url = pending && new URL(pending.url);
      if (!pending || !url || url.origin !== location.origin || url.pathname !== location.pathname) {
        history.replaceState(history.state, "", location.pathname + location.search);
        return;
      }
      history.replaceState(history.state, "", url.href);
      window.scrollTo(0, pending.scroll);
      const response = await fetch(access, { method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, verifier: pending.verifier }), signal: AbortSignal.timeout(20000) }).catch(() => null);
      if (!response?.ok) {
        signInResult = "failed";
        return;
      }
      remember(await response.json() as Grant);
      signInResult = "signed-in";
      justSignedIn = true;
      return;
    }
    const token = sessionStorage.getItem(key);
    if (!token) return;
    const response = await fetch(access, { headers: { Authorization: `Bearer ${token}` }, credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (response.ok) grant = { token, expires: (await response.json()).expires };
    else forget();
  })().catch(() => {});

  const signIn = async () => {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const target = new URL(location.href);
    target.hash = "";
    const login = new URL("/widget/sign-in", studio);
    login.search = new URLSearchParams({ project: project.id, target: target.href, challenge, flow: "redirect" }).toString();
    sessionStorage.setItem(pendingKey, JSON.stringify({ verifier, url: location.href, scroll: scrollY } satisfies Pending));
    location.assign(login.href);
  };

  const sendImage = async (round: string, item: Annotation, token: string) => {
    const [header, data] = item.screenshot!.split(",");
    const image = endpoint(`/api/qa-submissions/${round}/images/${item.id}`);
    const response = await fetch(image, { method: "PUT", credentials: "omit",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": header.slice(5, header.indexOf(";")) },
      body: Uint8Array.from(atob(data), (char) => char.charCodeAt(0)), signal: AbortSignal.timeout(30000) }).catch(() => null);
    return Boolean(response?.ok);
  };

  return {
    project,
    returnedFromSignIn: async () => {
      await restored;
      const result = signInResult;
      signInResult = null;
      return result;
    },
    send: async ({ text, annotations }, beforeLeaving) => {
      await restored;
      const fresh = justSignedIn;
      justSignedIn = false;
      // Images follow in their own requests, so one large round still fits.
      const comments = JSON.parse(text) as { batch: { annotations: { screenshot: unknown }[] } };
      for (const item of comments.batch.annotations) item.screenshot = null;
      const body = JSON.stringify(comments);
      if (new Blob([body]).size > roundRequestLimit) throw new Error("This round is too large to send. Copy JSON instead.");

      if (!grant || grant.expires * 1000 <= Date.now()) {
        forget();
        // Learn whether this preview may send at all before leaving the page to sign in.
        const check = await fetch(access, { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15000) }).catch(() => null);
        if (check?.status === 403) throw notConnected();
        if (check?.status !== 401) throw new Error("QA Studio can’t be reached. Your drafts are kept.");
        beforeLeaving();
        await signIn();
        return "left";
      }
      const { token } = grant;
      const response = await fetch(endpoint("/api/qa-submissions"), { method: "POST", credentials: "omit",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(20000) });
      if (response.status === 401) {
        forget();
        if (fresh) throw new Error("Sign-in didn’t work. Your drafts are kept. Try again.");
        beforeLeaving();
        await signIn();
        return "left";
      }
      if (response.status === 403) throw notConnected();
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || "Couldn’t submit QA. Your drafts are kept.");

      const { id } = await response.json() as { id: string };
      let missing = 0;
      for (const item of annotations) {
        if (item.screenshot && !(await sendImage(id, item, token)) && !(await sendImage(id, item, token))) missing += 1;
      }
      if (missing) {
        throw new Error(`The comments were sent, but ${missing === 1 ? "1 image" : `${missing} images`} didn’t upload. Submit again to retry.`);
      }
      return "sent";
    },
  };
};
