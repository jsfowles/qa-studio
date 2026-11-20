import { useEffect, useRef, useState } from "react";
import { Api, ApiError } from "../shared/api";
import type { Project, User } from "../shared/model";
import { DeskGate, type DashboardTheme } from "./Dashboard";

export async function reviewGoogleSession(api: Api): Promise<string> {
  try {
    const session = await api.request<{ token: string | null }>("/auth/google/session", {});
    return session.token || "";
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return "";
    // Earlier Studio deployments authenticate Google reviewers with a tab-scoped session.
    if (error instanceof ApiError && (error.status === 404 || error.status === 405)) return api.token;
    throw error;
  }
}

export function ReviewStart({ api, project, user, theme, setTheme }: {
  api: Api; project?: Project; user: User; theme: DashboardTheme; setTheme(theme: DashboardTheme): void;
}) {
  const [status, setStatus] = useState<"idle" | "opening" | "connected">("idle");
  const [error, setError] = useState("");
  const opened = useRef<Window | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => { stop.current?.(); }, [api, project?.id, user.id]);
  function start() {
    if (!project || !user.email || !URL.canParse(project.previewUrl)) return;
    const page = new URL(project.previewUrl);
    if (page.protocol !== "https:" || page.username || page.password || !project.origins.includes(page.origin)) {
      setError("Check the saved preview URL in project settings.");
      return;
    }
    if (status === "connected" && opened.current && !opened.current.closed) { opened.current.focus(); return; }
    stop.current?.();
    setError("");
    const state = crypto.randomUUID(), key = crypto.randomUUID();
    page.searchParams.set("qaStudio", "1");
    page.searchParams.set("qaProject", project.id);
    page.hash = new URLSearchParams({ qaReview: state, key }).toString();
    const preview = window.open(page.href, "_blank");
    if (!preview) { setError("Allow QA Studio to open the preview in a new tab."); return; }
    opened.current = preview;
    setStatus("opening");
    let active = true;
    let port: MessagePort | undefined;
    function finish(message?: string) {
      if (!active) return;
      stop.current?.();
      setError(message || "");
      setStatus(message ? "idle" : "connected");
    }
    const receive = async (event: MessageEvent) => {
      if (port || !event.isTrusted || event.origin !== page.origin || event.source !== preview ||
          event.data?.type !== "qa-studio-storage-channel" || event.data.state !== state ||
          event.data.key !== key || event.ports.length !== 1) return;
      port = event.ports[0];
      port.onmessage = ({ data }) => {
        if (data?.type === "qa-studio-storage-accepted") finish();
        else if (data?.type === "qa-studio-storage-error") finish("The preview could not save the connection.");
      };
      try {
        const session = await reviewGoogleSession(api);
        if (!active) return;
        if (!session || session !== api.token) throw new Error("Your signed-in account changed. Reload to start a review.");
        const grant = await api.connectStorage(project.id, page.origin, event.data.resume);
        if (active && grant.user.id === user.id && grant.user.email === user.email) {
          port.postMessage({ type: "qa-studio-storage-connected", grant });
        } else if (active) throw new Error("Your signed-in account changed. Reload to start a review.");
      } catch (err) {
        if (!active) return;
        const message = err instanceof Error ? err.message : "Could not connect the preview.";
        port.postMessage({ type: "qa-studio-storage-error", error: message });
        finish(message);
      }
    };
    window.addEventListener("message", receive);
    const poll = window.setInterval(() => {
      if (preview.closed) finish("The preview tab closed before it connected.");
      else if (!port) preview.postMessage({ type: "qa-studio-storage-ready", state }, page.origin);
    }, 300);
    const timeout = window.setTimeout(() => finish("The preview did not connect. Check that the widget is enabled on the saved preview."), 60000);
    stop.current = () => {
      active = false;
      window.clearInterval(poll);
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
      port?.close();
      stop.current = null;
    };
  }
  return <DeskGate theme={theme} setTheme={setTheme} title={project?.name || "Review unavailable"}
    description={<p>{project && user.email ? <>Your feedback will be saved as <strong>{user.email}</strong>.</> : "This review needs a registered project and a verified work email."}</p>}>
    {project && user.email && <button className="button primary" onClick={start} disabled={status === "opening"}>
      {status === "opening" ? "Connecting preview…" : status === "connected" ? "Return to preview" : "Start review"}
    </button>}
    {status === "connected" && <p role="status">The widget is connected in the preview tab.</p>}
    {error && <p role="alert">{error}</p>}
  </DeskGate>;
}
