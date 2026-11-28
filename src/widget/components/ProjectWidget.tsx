import { Activity, useEffect, useMemo, useRef, useState } from "react";
import { Widget, type WidgetConfig } from "./Widget";
import { annotationSchema, type Annotation } from "../model";
import { widgetSession, type Grant } from "../widget-session";
import { maxSubmissionBytes } from "../preview-review";
import styles from "./Widget.module.scss";

export const ProjectWidget = ({ cfg, project, studio, page }: { page: string; cfg: WidgetConfig; project: string; studio: string }) => {
  const session = useMemo(() => widgetSession(studio, project), [studio, project]);
  const [grant, setGrant] = useState<Grant | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState(false);
  const editor = useRef<Annotation | null>(null);
  const resumeKey = `qa-studio:editor:${project}:${page}`;
  const loadEditor = () => {
    try {
      return annotationSchema.safeParse(JSON.parse(sessionStorage.getItem(resumeKey) || "null")).data;
    } catch { return undefined; }
  };
  const accept = (value: Grant | null) => {
    if (value) setOpened(true);
    setGrant(value);
  };
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    session.restore().then(value => {
      if (!controller.signal.aborted) accept(value);
    }).catch(() => {}).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [session]);
  useEffect(() => {
    if (!grant) return;
    const check = () => { if (grant.expires * 1000 <= Date.now()) setGrant(null); };
    const timer = setTimeout(check, Math.max(0, grant.expires * 1000 - Date.now()));
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => { clearTimeout(timer); window.removeEventListener("pageshow", check); document.removeEventListener("visibilitychange", check); };
  }, [grant]);
  const login = async () => {
    const signal = lifetime.current?.signal;
    if (!signal || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await session.open(signal, () => {
        if (editor.current) sessionStorage.setItem(resumeKey, JSON.stringify(editor.current));
      });
      if (!signal.aborted) accept(result);
    } catch {
      if (!signal.aborted) setError("Couldn’t open QA Studio. Try signing in again.");
    } finally { if (!signal.aborted) setBusy(false); }
  };
  const send = async (json: string) => {
    if (new Blob([json]).size > maxSubmissionBytes) throw new Error("Remove an attachment and try again.");
    if (!grant || grant.expires * 1000 <= Date.now()) { setGrant(null); return false; }
    const url = new URL("/api/qa-submissions", studio);
    url.searchParams.set("project", project);
    const response = await fetch(url, { method: "POST", credentials: "omit",
      headers: { Authorization: `Bearer ${grant.token}`, "Content-Type": "application/json" }, body: json, signal: AbortSignal.timeout(20000) });
    if (response.status === 401) { setGrant(null); return false; }
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || "Couldn’t submit QA. Your drafts are kept.");
    return true;
  };
  return <>
    {!grant && <><button type="button" className={`${styles.primary} ${styles.launcher}`} disabled={busy} onClick={login} data-motion="surface" data-motion-key="dock">
      {busy ? "Opening QA…" : "Sign in to QA"}</button>
      {error && <div className={styles.railStatus} data-motion="surface"><p role="alert" className={styles.panelStatus}>{error}</p></div>}</>}
    {opened && <Activity mode={grant ? "visible" : "hidden"}>
      <Widget key={page} cfg={{ ...cfg, projectId: project, loadEditor, trackEditor: value => {
        editor.current = value;
        try { sessionStorage.removeItem(resumeKey); } catch { /* Storage is optional. */ }
      }, submit: { send, scope: "page" } }} />
    </Activity>}
  </>;
};
