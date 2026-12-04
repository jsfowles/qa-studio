import { siteIcon } from "./site-icon";
import type { Annotation } from "./model";

type Grant = { token: string; expires: number };
type Pending = { verifier: string; url: string; scroll: number };

export type PreviewAccess =
  | { status: "connected" | "unreachable" }
  | { status: "unsupported"; branchUrl?: string };

export type ProjectConnection = {
  project: { id: string; pr?: string; branch?: string; deploy?: string; commit?: string };
  checkPreview(): Promise<PreviewAccess>;
  /**
   * Sends a round to the project, signing the reviewer in first when needed.
   * "left" means the page is on its way to sign-in and will come back.
   * `beforeLeaving` runs just before that, and throws to keep the reviewer on the page.
   */
  send(round: { body: string; annotations: Annotation[] }, beforeLeaving: () => void): Promise<{ completed: Annotation[]; retryableImages: number; unconfirmedImages: number } | "left">;
  /** Reported once, on the page load that comes back from the sign-in a send started. */
  returnedFromSignIn(): Promise<"signed-in" | "failed" | null>;
};

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

const sha256 = async (data: BufferSource) => base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
const digest = (text: string) => sha256(new TextEncoder().encode(text));

export const previewChallenge = async () => {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = await digest(verifier);
  return { verifier, challenge };
};

/** The link between a preview page and its project in QA Studio. */
export const connectProject = (
  studio: string,
  { branchUrl, ...project }: ProjectConnection["project"] & { branchUrl?: string },
): ProjectConnection => {
  const endpoint = (path: string) => {
    const url = new URL(path, studio);
    url.searchParams.set("project", project.id);
    return url;
  };
  const access = endpoint("/api/qa-submissions/access");
  const previewCheck = new URL(access);
  if (branchUrl) previewCheck.searchParams.set("branchUrl", branchUrl);
  const key = `qa-studio:access:${studio}:${project.id}`;
  const pendingKey = key + ":return";
  const imageKey = key + ":unconfirmed";
  const iconKey = `qa-studio:icon:${studio}:${project.id}`;
  let imageProgress: Record<string, string> | undefined;
  const readProgress = (): Record<string, string> => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(imageKey) || "null");
      if (!saved?.round) return saved?.progress ?? {};
      // Older widgets stored one round per retry.
      const progress: Record<string, string> = {};
      for (const comment of saved.ids) progress[saved.round + "/" + comment] = "404";
      for (const [comment, hash] of Object.entries<string>(saved.confirmed ?? {})) {
        progress[saved.round + "/" + comment] = hash;
      }
      return progress;
    } catch { return {}; }
  };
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
    const { verifier, challenge } = await previewChallenge();
    const target = new URL(location.href);
    target.hash = "";
    const login = new URL("/widget/sign-in", studio);
    login.search = new URLSearchParams({ project: project.id, target: target.href, challenge }).toString();
    sessionStorage.setItem(pendingKey, JSON.stringify({ verifier, url: location.href, scroll: scrollY } satisfies Pending));
    location.assign(login.href);
  };

  const sendImage = async (round: string, item: Annotation, token: string) => {
    const [header, data] = item.screenshot!.split(",");
    const image = endpoint(`/api/qa-submissions/${round}/images/${item.id}`);
    return fetch(image, { method: "PUT", credentials: "omit",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": header.slice(5, header.indexOf(";")) },
      body: Uint8Array.from(atob(data), (char) => char.charCodeAt(0)), signal: AbortSignal.timeout(30000) }).catch(() => null);
  };

  // The project keeps the latest icon. This tab sends each icon file once.
  const sendIcon = async (token: string) => {
    const icon = await siteIcon();
    if (!icon) return;
    const source = await sha256(icon.source);
    try { if (sessionStorage.getItem(iconKey) === source) return; } catch { /* Send it again. */ }
    const target = endpoint("/api/qa-submissions/icon");
    target.searchParams.set("source", source);
    const response = await fetch(target, { method: "PUT", credentials: "omit",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png" }, body: icon.png, signal: AbortSignal.timeout(15000) });
    if (response.ok) try { sessionStorage.setItem(iconKey, source); } catch { /* The next send repeats it. */ }
  };

  return {
    project,
    checkPreview: async () => {
      const response = await fetch(previewCheck, {
        credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      if (response?.status === 401 || response?.status === 200) return { status: "connected" };
      if (response?.status !== 403) return { status: "unreachable" };
      const body = await response.json().catch(() => null);
      if (branchUrl && body?.branchUrl === branchUrl) {
        try {
          const branch = new URL(branchUrl);
          if (branch.protocol === "https:" && branch.origin === branchUrl) {
            branch.pathname = location.pathname;
            return { status: "unsupported", branchUrl: branch.href };
          }
        } catch { /* Skip a malformed branch URL. */ }
      }
      return { status: "unsupported" };
    },
    returnedFromSignIn: async () => {
      await restored;
      const result = signInResult;
      signInResult = null;
      return result;
    },
    send: async ({ body, annotations }, beforeLeaving) => {
      await restored;
      const fresh = justSignedIn;
      justSignedIn = false;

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
      const submissions = endpoint("/api/qa-submissions");
      submissions.searchParams.set("receipts", "by-comment");
      const response = await fetch(submissions, { method: "POST", credentials: "omit",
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

      const { id, rounds } = await response.json() as { id: string; rounds?: Record<string, string> };
      // The icon is extra. It never fails the round and holds up its result for at most two seconds.
      const icon = sendIcon(token).catch(() => {});
      const previous = imageProgress ?? readProgress();
      const progress: Record<string, string> = {};
      const uploaded = new Map<string, string>();
      const pending = new Set<string>();
      const unconfirmed: string[] = [];
      let retryableImages = 0;
      for (const item of annotations) {
        if (!item.screenshot) continue;
        const owner = rounds?.[item.id] ?? id;
        const target = owner + "/" + item.id;
        const last = previous[target];
        if (last === "404") {
          progress[target] = last;
          unconfirmed.push(owner);
          continue;
        }
        if (last && last === await digest(item.screenshot)) {
          progress[target] = last;
          continue;
        }
        let upload = await sendImage(owner, item, token);
        if (!upload?.ok && upload?.status !== 404) upload = await sendImage(owner, item, token);
        if (upload?.ok) uploaded.set(target, item.screenshot);
        else if (upload?.status === 404) {
          progress[target] = "404";
          unconfirmed.push(owner);
        } else {
          retryableImages++;
          pending.add(owner);
        }
      }
      // Only a partial send needs fingerprints. Reviewers may replace an image on the same comment.
      if (retryableImages) {
        for (const [target, image] of uploaded) progress[target] = await digest(image);
      }
      imageProgress = retryableImages ? progress : {};
      try {
        if (retryableImages) sessionStorage.setItem(imageKey, JSON.stringify({ progress }));
        else sessionStorage.removeItem(imageKey);
      } catch { /* Keep the result in memory when storage is unavailable. */ }
      await Promise.race([icon, new Promise((done) => setTimeout(done, 2000))]);
      return {
        completed: annotations.filter(item => !pending.has(rounds?.[item.id] ?? id)),
        retryableImages,
        unconfirmedImages: unconfirmed.filter(owner => !pending.has(owner)).length,
      };
    },
  };
};
