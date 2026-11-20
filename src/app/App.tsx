import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Plus,
  Folder,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clipboard,
  Code2,
  Ellipsis,
  Inbox,
  Layers,
  LogOut,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  Trash2,
  X,
} from "lucide-react";
import { buildDeskRounds, issuePath, slug, type DeskFilters } from "./deskRounds";
import { changeLayout, Reveal } from "./LayoutMotion";
import { Api, ApiError } from "../shared/api";
import { ReviewStart, reviewGoogleSession } from "./ReviewStart";
import { annotationReport } from "../shared/report";
import { MarkShape } from "../shared/Marks";
import { Dashboard, DashboardLoading, DeskGate, DeskTheme, ReviewLinks, saveDashboardTheme, type DashboardTheme } from "./Dashboard";
import {
  batchInputSchema,
  reviewPilotProject,
  reviewPilotSlug,
  linearIssueKey,
  replaySchema,
  priorityNames,
  scopeLabel,
  targetLabel,
  targetsOf,
  appliesAt,
  breakpointAt,
  type Annotation,
  type Batch,
  type BatchStatus,
  type Config,
  type Project,
  type ProtectedReceipt,
  type Round,
  type User,
} from "../shared/model";

const tokenKey = "qa-studio:inbox:token";
const statusNames: Record<BatchStatus, string> = {
  submitted: "Needs approval",
  approved: "Approved",
  queued: "Waiting for worker",
  running: "Agent working",
  completed: "Ready for review",
  failed: "Agent failed",
  needs_attention: "Needs attention",
};
const date = (value: string) =>
  new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
const errText = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "The request could not be completed.";
function readToken() {
  try {
    return sessionStorage.getItem(tokenKey) || "";
  } catch {
    return "";
  }
}
function saveToken(value: string) {
  try {
    if (value) sessionStorage.setItem(tokenKey, value);
    else sessionStorage.removeItem(tokenKey);
  } catch {
    /* The current tab can still use the session. */
  }
}
function previewUrl(project: Project, pageUrl?: string) {
  const url = new URL(pageUrl || project.previewUrl);
  const preview = new URL(project.previewUrl);
  if (url.origin === preview.origin && url.pathname === preview.pathname) {
    for (const [key, value] of preview.searchParams) {
      if (!url.searchParams.has(key)) url.searchParams.append(key, value);
    }
  }
  url.searchParams.set("qaStudio", "1");
  return url.href;
}
function BpIcon({ name }: { name: string }) {
  const Icon =
    name === "mobile" ? Smartphone : name === "tablet" ? Tablet : Monitor;
  return <Icon size={13} aria-hidden="true" />;
}
function Status({ status, label = statusNames[status] }: { status: BatchStatus; label?: string }) {
  return (
    <span className={`status status-${status}`}>
      <span className="status-dot" aria-hidden="true" />
      {label}
    </span>
  );
}
function Priority({ value }: { value: Annotation["priority"] }) {
  return (
    <span className={`priority priority-${value}`}>
      <span />
      {priorityNames[value]}
    </span>
  );
}

type GoogleApi = {
  accounts: {
    id: {
      initialize(opts: {
        client_id: string;
        callback(result: { credential: string }): void;
      }): void;
      renderButton(node: HTMLElement, opts: Record<string, unknown>): void;
      cancel(): void;
    };
  };
};
function GoogleSignIn({
  clientId,
  theme,
  onCredential,
  onError,
}: {
  clientId: string;
  theme: DashboardTheme;
  onCredential(value: string): void;
  onError(value: string): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const google = () => (window as Window & { google?: GoogleApi }).google;
    const mount = () => {
      const api = google()?.accounts.id;
      if (cancelled || !api) return;
      api.initialize({
        client_id: clientId,
        callback: (result) => {
          if (!cancelled) onCredential(result.credential);
        },
      });
      setReady(true);
    };
    let script: HTMLScriptElement | null = null;
    const reportError = () => onError("Google sign-in could not load. Check your connection and reload.");
    if (google()) mount();
    else {
      script = document.querySelector<HTMLScriptElement>(
        "script[data-qa-google]",
      );
      if (!script) {
        script = document.createElement("script");
        script.src = "https://accounts.google.com/gsi/client";
        script.async = true;
        script.dataset.qaGoogle = "true";
        document.head.append(script);
      }
      script.addEventListener("load", mount, { once: true });
      script.addEventListener("error", reportError, { once: true });
    }
    return () => {
      cancelled = true;
      script?.removeEventListener("load", mount);
      script?.removeEventListener("error", reportError);
    };
  }, [clientId, onCredential, onError]);

  useEffect(() => {
    const el = root.current;
    const api = (window as Window & { google?: GoogleApi }).google?.accounts.id;
    if (!ready || !el || !api) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    let lastWidth = 0;
    let lastTheme = "";
    const draw = () => {
      const width = el.clientWidth;
      const buttonTheme = theme === "dark" || (theme === "system" && media.matches) ? "outline_dark" : "outline";
      if (!width || (width === lastWidth && buttonTheme === lastTheme)) return;
      lastWidth = width;
      lastTheme = buttonTheme;
      el.replaceChildren();
      api.renderButton(el, { theme: buttonTheme, size: "large", text: "signin_with", shape: "rectangular", width: String(width) });
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    if (theme === "system") media.addEventListener("change", draw);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", draw);
    };
  }, [ready, theme]);
  return <div className="google-signin" ref={root} />;
}

function Evidence({ item }: { item: Annotation }) {
  if (!item.screenshot && !item.marks.length) return null;
  const { rect, viewport: v } = item.imageFrame || item.capture;
  return <details className="evidence studio-disclosure">
    <summary><Layers size={14} aria-hidden="true"/>{item.imageType === "upload" ? "Attached image" : "On the page"}<span>{item.screenshot ? "Saved image" : "No image saved"}</span></summary>
    {item.screenshot ? <figure>
      {item.imageType === "upload" ? <img src={item.screenshot} alt="Reference attached to this comment"/> : <svg className="evidence-frame page-evidence" viewBox={`${rect.x-v.scrollX} ${rect.y-v.scrollY} ${rect.width} ${rect.height}`} width={rect.width} height={rect.height} role="img" aria-label="Captured element and markup">
        <image href={item.screenshot} x={rect.x-v.scrollX} y={rect.y-v.scrollY} width={rect.width} height={rect.height}/>
        {item.marks.map(mark=><MarkShape key={mark.id} mark={mark} offset={{x:v.scrollX,y:v.scrollY}}/>)}
      </svg>}
      <figcaption>{item.imageType === "upload" ? "Attached reference" : "Saved element capture"}</figcaption>
    </figure> : <p className="evidence-note">This file has no page image. <a href={item.capture.url} target="_blank" rel="noreferrer">Open preview <ArrowUpRight size={12}/></a></p>}
  </details>;
}
function Comment({
  item,
  index,
  copy,
}: {
  item: Annotation;
  index: number;
  copy(text: string): void;
}) {
  const c = item.capture;
  const css = Object.entries(c.styles).filter(([, value]) => value !== "");
  return (
    <article className="comment-card" id={`comment-${item.id}`}>
      <header className="comment-top">
        <span className="comment-number">{index + 1}</span>
        <Priority value={item.priority} />
        {item.repeatAsk && <span className="repeat-ask-tag">Repeat ask</span>}
        <span className="capture-scope">
          <BpIcon name={c.breakpoint.id} />
          {targetLabel(item)}
          <span>{c.viewport.width}px</span>
        </span>
      </header>
      <p className="comment-text">{item.comment}</p>
      <p className="target-name">{c.element}</p>
      {item.video && (
        <a href={item.video} target="_blank" rel="noopener noreferrer">
          View recording
        </a>
      )}
      <Evidence item={item} />
      <details className="css-details studio-disclosure">
        <summary>
          <Code2 size={14} aria-hidden="true" />
          CSS and element details<span>{css.length} properties</span>
        </summary>
        <dl className="facts">
          <dt>Selector</dt>
          <dd>
            <code>{c.selector}</code>
          </dd>
          <dt>Full DOM path</dt>
          <dd>
            <code>{c.fullPath}</code>
          </dd>
          <dt>Classes</dt>
          <dd>
            <code>{c.classes || "None"}</code>
          </dd>
          <dt>Size</dt>
          <dd>
            {Math.round(c.rect.width * 100) / 100} ×{" "}
            {Math.round(c.rect.height * 100) / 100} CSS px
          </dd>
          <dt>Page</dt>
          <dd>
            <a href={c.url} target="_blank" rel="noreferrer">
              {c.path}
              <ArrowUpRight size={12} aria-hidden="true" />
            </a>
          </dd>
          <dt>Source</dt>
          <dd>
            {c.source ||
              "Not available from this page. Use the selector and classes to find the owning source."}
          </dd>
        </dl>
        <table className="css-table">
          <caption>Computed CSS at capture</caption>
          <tbody>
            {css.map(([key, value]) => (
              <tr key={key}>
                <th scope="row">{key}</th>
                <td>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {c.parent && (
          <details className="nested-details studio-disclosure">
            <summary>Parent element</summary>
            <p className="target-name">{c.parent.element}</p>
            <pre>
              {Object.entries(c.parent.styles)
                .map(([key, value]) => `${key}: ${value};`)
                .join("\n")}
            </pre>
          </details>
        )}
        <details className="nested-details studio-disclosure">
          <summary>Browser and nearby context</summary>
          <dl className="facts">
            <dt>Viewport</dt>
            <dd>
              {c.viewport.width} × {c.viewport.height} CSS px
            </dd>
            <dt>Pixel ratio</dt>
            <dd>{c.viewport.dpr}</dd>
            <dt>Browser</dt>
            <dd>{c.viewport.userAgent}</dd>
            <dt>Nearby text</dt>
            <dd>{c.nearby || "None captured"}</dd>
          </dl>
        </details>
        <button
          className="button small"
          onClick={() => copy(annotationReport(item, index + 1))}
        >
          <Clipboard size={13} aria-hidden="true" />
          Copy comment report
        </button>
      </details>
    </article>
  );
}

const currentPath = () => location.pathname + location.search;
function shortRoundId(id: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return "";
  const pairs = id.replaceAll("-", "").match(/../g)!;
  const bytes = String.fromCharCode(...pairs.map((pair) => Number.parseInt(pair, 16)));
  return btoa(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function expandRoundId(segment: string) {
  const token = segment.match(/-([A-Za-z0-9_-]{22})$/)?.[1];
  if (!token) return "";
  const bytes = atob(token.replaceAll("-", "+").replaceAll("_", "/"));
  const hex = Array.from(bytes, (byte) => byte.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  const id = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  return shortRoundId(id) === token ? id : "";
}

function roundPath(round: Pick<Round, "id" | "title" | "linearIssue" | "project">, project: Project | undefined) {
  const base = issuePath(project ?? round.project, round.linearIssue);
  const id = shortRoundId(round.id);
  return base && id ? `${base}/${slug(round.title) || "round"}-${id}` : "";
}

const hostedReplayPage = (project: Project) => {
  if (!URL.canParse(project.previewUrl)) return null;
  const page = new URL(project.previewUrl);
  if (page.protocol !== "https:" || page.origin === location.origin || page.username || page.password ||
      !project.origins.includes(page.origin)) return null;
  return page;
};

function hostedReplay(batch: Batch, project?: Project) {
  if (!project || project.id !== batch.projectId) return "";
  const page = hostedReplayPage(project);
  if (!page) return "";
  const samePage = batch.annotations.every(({ capture }) => {
    if (!URL.canParse(capture.url)) return false;
    const captured = new URL(capture.url);
    return captured.origin === page.origin && captured.pathname === page.pathname && capture.path === page.pathname;
  });
  return samePage ? page.href : "";
}

const replayTimeout = 10000;
const replaySandbox = "allow-scripts allow-same-origin";

const replayFrame = (url: string, session: string) => {
  const page = new URL(url);
  page.searchParams.set("qaPlayback", session);
  return { page, name: `qa-playback:${session}` };
};

const isReplayMessage = (event: MessageEvent, child: Window | null | undefined, page: URL, session: string) =>
  Boolean(child && event.source === child && event.origin !== "null" && event.origin === page.origin &&
    event.data?.session === session);

const isReplayReady = (data: { type?: string; path?: string }, page: URL) =>
  data.type === "qa-playback:ready" && data.path === page.pathname;

const PreviewReplayCheck = ({ project }: { project: Project }) => {
  const url = hostedReplayPage(project)?.href;
  const [status, setStatus] = useState<"checking" | "ready" | "unavailable">("checking");

  useEffect(() => {
    if (!url) return;

    const session = crypto.randomUUID();
    const { page, name } = replayFrame(url, session);
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.name = name;
    frame.title = "Live replay connection check";
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("sandbox", replaySandbox);
    frame.src = page.href;

    const ping = () => frame.contentWindow?.postMessage({ type: "qa-playback:ping", session }, page.origin);
    const receive = (event: MessageEvent) => {
      if (!isReplayMessage(event, frame.contentWindow, page, session) || !isReplayReady(event.data, page)) return;
      cleanup();
      setStatus("ready");
    };
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
      frame.removeEventListener("load", ping);
      frame.remove();
    };
    const timer = setTimeout(() => {
      cleanup();
      setStatus("unavailable");
    }, replayTimeout);
    window.addEventListener("message", receive);
    frame.addEventListener("load", ping);
    document.body.append(frame);
    return cleanup;
  }, [url]);

  return (
    <p className="studio-notice" role="status">
      {!url ? "Live replay needs a registered HTTPS preview outside QA Studio."
        : status === "checking" ? "Checking live replay…"
        : status === "ready" ? "Live replay ready."
        : "Live replay unavailable. The preview did not respond inside QA Studio. Check that it allows QA Studio to frame it and loads the replay script."}
    </p>
  );
};

type CommentOrder = "original" | "priority";

const priorityOrder: Record<Annotation["priority"], number> = { high: 0, medium: 1, low: 2 };

function orderedComments(annotations: Annotation[], order: CommentOrder) {
  const rows = annotations.map((item, index) => ({ item, index }));
  if (order === "priority") {
    rows.sort((a, b) => priorityOrder[a.item.priority] - priorityOrder[b.item.priority] || a.index - b.index);
  }
  return rows;
}

function CommentSort({ order, setOrder }: {
  order: CommentOrder;
  setOrder(order: CommentOrder): void;
}) {
  const [status, setStatus] = useState("");
  return (
    <div className="comment-sort">
      <label>
        Sort comments
        <select value={order} onChange={(event) => {
          const next = event.currentTarget.value === "priority" ? "priority" : "original";
          const section = event.currentTarget.closest("section");
          const list = section?.querySelector<HTMLElement>(".playback-notes") ?? section;
          changeLayout(list, () => setOrder(next), ".comment-card, .playback-notes > li");
          setStatus(next === "priority" ? "Comments sorted from high to low priority." : "Comments restored to original order.");
        }}>
          <option value="original">Original order</option>
          <option value="priority">Priority</option>
        </select>
      </label>
      <span className="sr-only" role="status">{status}</span>
    </div>
  );
}

const commentPreviewWidth = (item: Annotation, project: Project, width: number) => {
  if (appliesAt(item, width, breakpointAt(project, width))) return width;

  const target = targetsOf(item);
  const capturedWidth = item.capture.viewport.width;
  let closest = width;
  let distance = Infinity;
  for (const breakpoint of project.breakpoints) {
    if (!target.breakpoints.includes(breakpoint.id)) continue;
    const min = Math.max(1, Math.ceil(breakpoint.min), target.min ?? 1);
    const max = Math.min(breakpoint.max === null ? Infinity : Math.ceil(breakpoint.max) - 1, target.max ?? Infinity);
    if (min > max) continue;
    const candidate = Math.max(min, Math.min(max, capturedWidth));
    const offset = Math.abs(candidate - capturedWidth);
    if (offset < distance) {
      closest = candidate;
      distance = offset;
    }
  }
  return closest;
};

function LiveReview({ batch, url, source, order, setOrder, onUnavailable }: {
  batch: Batch; url: string; source?: string;
  order: CommentOrder; setOrder(order: CommentOrder): void;
  onUnavailable(roundId: string): void;
}) {
  const { annotations, project, id: roundId } = batch;
  const rows = orderedComments(annotations, order);
  const replay = useMemo(() => replaySchema.parse({
    annotations,
    breakpoints: project.breakpoints,
  }), [annotations, project.breakpoints]);
  const frame = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const notes = useRef<HTMLOListElement>(null);
  const session = useRef(crypto.randomUUID()).current;
  const [{ id, width }, setView] = useState(() => {
    const width = innerWidth < 1300 ? 390 : innerWidth < 1600 ? 900 : annotations[0].capture.viewport.width;
    const bp = breakpointAt(project, width);
    const items = annotations.filter(a => appliesAt(a, width, bp));
    const item = items.find(a => a.marks.some(m => m.kind === "arrow")) || items.find(a => a.marks.length) || items[0] || annotations[0];
    return { id: item.id, width: commentPreviewWidth(item, project, width) };
  });
  const setWidth = (width: number) => setView(view => ({ ...view, width }));
  const [hint, setHint] = useState(true);
  const mobileNote = useRef<HTMLDivElement>(null);
  const selectedCss = useRef<HTMLPreElement>(null);
  const selectComment = useCallback((id: string, dismissHint = false) => {
    const item = annotations.find(a => a.id === id);
    if (!item) return;
    const panel = mobileNote.current?.offsetHeight ? mobileNote.current : selectedCss.current;
    changeLayout(panel, () => {
      setView(view => ({ id, width: commentPreviewWidth(item, project, view.width) }));
      if (dismissHint) setHint(false);
    });
  }, [annotations, project]);
  const [size, setSize] = useState({ width: 800, height: 700 });
  const [fit, setFit] = useState(true);
  const [ready, setReady] = useState(false);
  const [reload, setReload] = useState(0);
  const [pins, setPins] = useState(true);
  const [error, setError] = useState("");
  const [state, setState] = useState<{id:string; found:boolean; applies:boolean; marks:number; missing:number; width:number} | null>(null);
  const { page, name: frameName } = useMemo(() => replayFrame(url, session), [url, session]);
  const item = annotations.find(a => a.id === id)!;
  const bp = breakpointAt(project, width);
  const applicable = appliesAt(item, width, bp);
  const scale = fit ? Math.min(1, size.width / width) : 1;
  function send(type: string, data: object = {}) { frame.current?.contentWindow?.postMessage({ type, session, ...data }, page.origin); }
  useEffect(() => {
    const list = notes.current, selected = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (list && selected) list.scrollTo({ top:list.scrollTop+selected.getBoundingClientRect().top-list.getBoundingClientRect().top-8, behavior:"instant" });
  }, [id, hint]);
  useEffect(() => {
    let frame = 0;
    const obs = new ResizeObserver(([{ contentRect }]) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setSize({ width: contentRect.width, height: contentRect.height });
      });
    });
    if (stage.current) obs.observe(stage.current);
    return () => {
      obs.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  useEffect(() => {
    const receive = (e:MessageEvent) => {
      if (!isReplayMessage(e, frame.current?.contentWindow, page, session)) return;
      if (isReplayReady(e.data, page)) { setReady(true); setError(""); }
      if (e.data.type === "qa-playback:selected" && typeof e.data.id === "string") selectComment(e.data.id);
      if (e.data.type === "qa-playback:state" && annotations.some(a => a.id === e.data.id)) setState(e.data);
      if (e.data.type === "qa-playback:error" && typeof e.data.message === "string") setError(e.data.message);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [page.origin, page.pathname, annotations, session, selectComment]);
  useEffect(() => {
    if (ready) send("qa-playback:load", { replay });
  }, [ready, replay]);
  useEffect(() => { if (ready) send("qa-playback:pins", { show: pins }); }, [ready, pins]);
  useEffect(() => {
    if (!ready) return;
    const raf = requestAnimationFrame(() => send("qa-playback:select", { id }));
    return () => cancelAnimationFrame(raf);
  }, [ready, id, width]);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => onUnavailable(roundId), replayTimeout);
    return () => clearTimeout(timer);
  }, [ready, reload, roundId, onUnavailable]);
  return <section className="playback" aria-label="Live QA review">
    <aside className="playback-comments">
      <CommentSort order={order} setOrder={(next) => {
        setOrder(next);
        notes.current?.scrollTo({ top: 0, behavior: "instant" });
      }} />
      <Reveal open={hint}><div className="playback-hint"><p>Select a comment to see it on the page</p><button className="icon-button" aria-label="Dismiss review hint" onClick={()=>setHint(false)}><X size={14}/></button></div></Reveal>
      <div className="playback-mobile-note" ref={mobileNote} data-resize>
        <label><span className="sr-only">Comment</span><select aria-label="Comment" value={id} onChange={e=>selectComment(e.target.value, true)}>{rows.map(({ item, index }) => <option key={item.id} value={item.id}>{index + 1}. {item.comment}</option>)}</select></label>
        <Priority value={item.priority}/>{item.repeatAsk && <span className="repeat-ask-tag">Repeat ask</span>}<p>{item.comment}</p><span className="playback-note-scope">{targetLabel(item)}</span>
      </div>
      <ol className="playback-notes" ref={notes}>
        {rows.map(({ item, index }) => <li key={item.id} id={`note-${item.id}`}><button className="playback-note" aria-pressed={item.id === id} onClick={() => selectComment(item.id, true)}>
          <span className="playback-note-meta"><span className="comment-number">{index + 1}</span><Priority value={item.priority}/>{item.repeatAsk && <span className="repeat-ask-tag">Repeat ask</span>}</span>
          <span className="playback-note-text">{item.comment}</span><span className="playback-note-scope">{targetLabel(item)}</span>
        </button></li>)}
      </ol>
      {source ? <a className="playback-source" href={source} target="_blank" rel="noreferrer">Original JSON <ArrowUpRight size={12}/></a> : null}
      <details className="playback-css studio-disclosure"><summary>Selected element CSS</summary><pre ref={selectedCss} data-resize>{item.capture.selector+"\n\n"+Object.entries(item.capture.styles).map(([key,value])=>`${key}: ${value};`).join("\n")}</pre></details>
      <Reveal open={Boolean(item.screenshot)}><details className="playback-attachment studio-disclosure"><summary>Attached image</summary><img src={item.screenshot || undefined} alt="Reference attached to this comment"/></details></Reveal>
    </aside>
    <div className="playback-page">
      <div className="playback-toolbar">
        <div role="group" aria-label="Preview size">{[["desktop",1440],["tablet",900],["mobile",390]].map(([name,w]) => <button key={name} className="button small" aria-pressed={bp.id === name} onClick={()=>setWidth(Number(w))}>{String(name)[0].toUpperCase()+String(name).slice(1)}</button>)}</div>
        <label><span className="sr-only">Preview width</span><input aria-label="Preview width" type="number" min="320" max="2000" value={width} onChange={e=>{const n=e.currentTarget.valueAsNumber;if(n>=320&&n<=2000)setWidth(n);}}/>px</label>
        <button className="button small" aria-pressed={pins} onClick={()=>setPins(!pins)}>Pins</button>
        <button className="button small" aria-pressed={fit} title={fit ? "Show at actual size" : "Fit preview to the panel"} onClick={()=>setFit(!fit)}>Fit <span className="playback-scale">{Math.round(scale*100)}%</span></button>
        <button className="icon-button" aria-label="Reload preview" onClick={()=>{setReady(false);setError("");setState(null);setReload(n=>n+1);}}><RefreshCw size={14}/></button>
      </div>
      <div className="playback-status" role="status">{error || !ready ? error || "Loading live preview…" : !applicable ? `This comment applies to ${targetLabel(item)}` : state?.id === id && !state.found ? "Element changed. The saved selector no longer matches." : `Live preview · Comment ${annotations.indexOf(item)+1}${state?.id === id && state.missing ? ` · ${state.missing} marks could not be placed` : ""}`}</div>
      <div className="playback-stage" ref={stage}>
        <div className="playback-viewport" style={{ width:width*scale, height:size.height }}>
          <iframe key={reload} ref={frame} name={frameName} src={page.href} title="Live website preview with QA overlay" referrerPolicy="no-referrer" sandbox={replaySandbox} onLoad={()=>{setReady(false);send("qa-playback:ping");}} style={{width,height:Math.max(500,Math.floor(size.height/scale)),transform:`scale(${scale})`}}/>
        </div>
      </div>
    </div>
  </section>;
}

function projectsForPreview(projects: Project[], origin: string, preview: string) {
  if (!URL.canParse(preview)) return [];
  const url = new URL(preview);
  if (url.origin !== origin || !["https:", "http:"].includes(url.protocol) ||
      url.username || url.password) return [];
  const candidates = projects.filter((project) => project.origins.includes(origin));
  const path = (value: URL) => value.pathname.replace(/\/+$/, "");
  const matching = candidates.filter((project) => {
    const registered = new URL(project.previewUrl);
    return registered.origin === origin && path(registered) === path(url);
  });
  return matching.length ? matching : candidates;
}

function focusRoundHeading(heading: HTMLHeadingElement | null) {
  if (history.state?.focusRound || history.state?.fromDeskRound) heading?.focus();
}

export function App({ initialTheme, mock }: {
  initialTheme: DashboardTheme;
  mock?: import("../../prototype/mock").MockApi;
}) {
  const [dashboardTheme, setTheme] = useState(initialTheme);
  const [config, setConfig] = useState<Config | null>(null);
  const [token, setToken] = useState(() => (mock ? "prototype" : readToken()));
  const [user, setUser] = useState<User | null>(null);
  const [rounds, setRounds] = useState<Round[]>([]);
  const [detail, setDetail] = useState<Batch | null>(null);
  const [missingRound, setMissingRound] = useState("");
  const [roundError, setRoundError] = useState("");
  const [roundRetry, setRoundRetry] = useState(0);
  const [listError, setListError] = useState("");
  const [evidenceRound, setEvidenceRound] = useState("");
  const [unavailableRound, setUnavailableRound] = useState("");
  const [commentOrder, setCommentOrder] = useState<CommentOrder>("original");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [handoffError, setHandoffError] = useState("");
  const [path, setPath] = useState(currentPath);
  const [creating, setCreating] = useState(false);
  const deskFilters = useRef<DeskFilters>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const projectsButton = useRef<HTMLButtonElement>(null);
  const [deskVisit, setDeskVisit] = useState<string>(() => history.state?.deskVisit ?? "initial");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [origins, setOrigins] = useState("");
  const [newRepo, setNewRepo] = useState("");
  const [newIssue, setNewIssue] = useState("");
  const [copyText, setCopyText] = useState("");
  const [connected, setConnected] = useState(false);
  const [submitChoice, setSubmitChoice] = useState("");
  const [preview, setPreview] = useState("");
  const [previewCheck, setPreviewCheck] = useState<{ projectId: string; attempt: number }>();
  const [allow, setAllow] = useState("");
  const [repoName, setRepoName] = useState("");
  const [projectIssue, setProjectIssue] = useState("");
  const [editingIssue, setEditingIssue] = useState("");
  const [roundIssue, setRoundIssue] = useState("");
  const [issueError, setIssueError] = useState("");
  const api = useMemo(() => mock || new Api("", token), [token, mock]);
  const seq = useRef(0);
  const copyField = useRef<HTMLTextAreaElement>(null);
  const reviewPanel = useRef<HTMLDivElement>(null);
  const previewUnavailable = useCallback((id: string) => {
    changeLayout(reviewPanel.current, () => setUnavailableRound(id));
  }, []);
  const roundActions = useRef<HTMLDivElement>(null);
  const route = new URL(path, location.origin);
  const params = route.searchParams;
  const parts = route.pathname.split("/").filter(Boolean);
  const issueRoute = (parts.length === 2 || parts.length === 3) &&
    /^[a-z0-9-]+$/.test(parts[0]) && /^[a-z][a-z0-9]*-\d+$/.test(parts[1])
    ? `/${parts[0]}/${parts[1]}` : "";
  const shortcut = issueRoute && parts.length === 3 ? expandRoundId(parts[2]) : "";
  const roundId = params.get("round") || params.get("batch") || shortcut;
  const roundView = Boolean(roundId || (issueRoute && parts.length === 3));
  const issueProjects = config?.projects.filter((p) => issuePath(p, p.linearIssue) === issueRoute && issueRoute) ?? [];
  const routeRound = roundId ? rounds.find((r) => r.id === roundId) : undefined;
  const reviewPage = route.pathname.replace(/\/$/, "") === "/review";
  const requestedProject = params.get("project");
  const projectId = (reviewPage && requestedProject === reviewPilotSlug ? reviewPilotProject : requestedProject) ||
    routeRound?.projectId ||
    (detail?.id === roundId ? detail.projectId : "") ||
    (issueProjects.length === 1 ? issueProjects[0].id : "");
  const isConnect = route.pathname.replace(/\/$/, "") === "/connect";
  const reviewPilot = reviewPage && projectId === reviewPilotProject;
  const showDesk = !isConnect && !roundView && !reviewPage;
  const requestedRepo = params.get("repo");
  const activeRepo = showDesk && !projectId && !issueRoute && requestedRepo &&
    config?.projects.some((p) => p.repoName === requestedRepo) ? requestedRepo : "";
  const archiveView = showDesk && !projectId && !issueRoute && params.get("archived") === "1";
  const storage = isConnect && params.get("storage") === "1";
  const relay = isConnect && !storage && params.get("relay") === "1";
  const popupReview = relay || storage;
  const direct = isConnect && !popupReview && params.get("direct") === "1";
  const isSubmit = isConnect && !popupReview && params.get("submit") === "1";
  const inlineConnect = isConnect && !popupReview && params.get("inline") === "1";
  const origin = params.get("origin") || "",
    state = params.get("state") || "";
  const [relayKey] = useState(() => {
    if (!popupReview) return "";
    const key = batchInputSchema.shape.id.safeParse(new URLSearchParams(location.hash.slice(1)).get("key"));
    return key.success ? key.data : "";
  });
  const routedSubmit = (isSubmit || popupReview) && params.has("preview");
  const discoverProject = routedSubmit && !params.has("project");
  const choices = discoverProject
    ? projectsForPreview(config?.projects ?? [], origin, params.get("preview") || "")
    : [];
  const project = discoverProject
    ? choices.length === 1 ? choices[0] : choices.find((p) => p.id === submitChoice)
    : config?.projects.find((p) => p.id === projectId);
  const desk = useMemo(() => buildDeskRounds(rounds, config?.projects ?? []), [rounds, config?.projects]);
  const { projectName, roundLabel } = desk;
  const projectRefs = project && !issueRoute ? desk.references(project.id) : undefined;
  const { previewUrl: savedPreview = "", repoName: savedRepo = "", linearIssue: savedIssue = "" } = project ?? {};
  const savedOrigins = project?.origins.join("\n") ?? "";
  const canCheckPreview = !mock && user?.role === "reviewer" && !user.scope;
  const checkPreview = (id: string) => {
    if (canCheckPreview) setPreviewCheck((current) => ({ projectId: id, attempt: (current?.attempt ?? 0) + 1 }));
  };
  useEffect(() => {
    setPreview(savedPreview);
    setAllow(savedOrigins);
    setRepoName(savedRepo);
    setProjectIssue(savedIssue);
  }, [project?.id, savedPreview, savedOrigins, savedRepo, savedIssue]);

  const hasOpener = Boolean(window.opener && /^[a-z0-9-]{20,100}$/i.test(state));
  const signInToConnect = Boolean(storage && hasOpener && relayKey && config?.storageSubmissions &&
    URL.canParse(origin) && new URL(origin).origin === origin && /^https?:\/\//.test(origin));
  const connectValid = Boolean(hasOpener && (!popupReview || relayKey) && (!direct || origin === location.origin) && project?.origins.includes(origin));
  const noProject = (routedSubmit || inlineConnect || popupReview) && (discoverProject ? choices.length === 0 : !connectValid);
  const chooseProject = discoverProject && hasOpener && choices.length > 1 && !project;
  const relayApproved = relay && connected && Boolean(user?.email);
  const title = roundView
    ? (user && detail?.id === roundId ? detail.title : "QA round")
    : (archiveView && "Archived projects") || (project && projectName(project)) || activeRepo || (issueRoute ? parts[1].toUpperCase()
      : isConnect || projectId ? "Submitted rounds" : "Review desk");
  useEffect(() => {
    document.title = `${title} | QA Studio`;
  }, [title]);
  useEffect(() => {
    const pop = (event: PopStateEvent) => {
      if (event.state?.deskVisit) setDeskVisit(event.state.deskVisit);
      setProjectsOpen(false);
      setPath(currentPath());
      setPreviewCheck(undefined);
      setError("");
      setNotice("");
      setCopyText("");
      setHandoffError("");
      setEditingIssue("");
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  function viewQuery() {
    const query = new URLSearchParams();
    if (mock) query.set("sample", "1");
    else if (params.has("live")) query.set("live", "1");
    return query;
  }
  function setDashboardTheme(theme: DashboardTheme) {
    saveDashboardTheme(theme);
    setTheme(theme);
  }
  function keepLivePath(url: string) {
    const query = viewQuery();
    return query.size ? `${url}?${query}` : url;
  }
  function repoHref(repo: string) {
    const query = viewQuery();
    query.set("repo", repo);
    return `/?${query}`;
  }
  function archiveHref() {
    const query = viewQuery();
    if (activeRepo) query.set("repo", activeRepo);
    query.set("archived", "1");
    return `/?${query}`;
  }
  function legacyPath(p: string, round = "") {
    const query = viewQuery();
    if (p) query.set("project", p);
    if (round) query.set("round", round);
    return "/" + (query.size ? "?" + query : "");
  }
  function href(p = "", round = "") {
    const linkedProject = config?.projects.find((item) => item.id === p);
    const linkedRound = rounds.find((item) => item.id === round);
    const pretty = linkedRound && roundPath(linkedRound, linkedProject);
    return pretty ? keepLivePath(pretty) : legacyPath(p, round);
  }
  function openPath(next: string, deskLink?: string) {
    if (showDesk) history.replaceState({ ...history.state, deskVisit, deskFilters: deskFilters.current, deskLink }, "");
    const visit = crypto.randomUUID();
    history.pushState({ deskVisit: visit, focusRound: Boolean(deskLink) || roundView }, "", next);
    setDeskVisit(visit);
    setProjectsOpen(false);
    setPath(currentPath());
    setPreviewCheck(undefined);
    setCreating(false);
    setError("");
    setNotice("");
    setCopyText("");
    setHandoffError("");
    setEditingIssue("");
    window.scrollTo(0, 0);
  }
  function navigate(p = "", round = "") {
    openPath(href(p, round));
  }
  function follow(e: React.MouseEvent<HTMLAnchorElement>, next: string, deskLink?: string) {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openPath(next, deskLink);
  }
  function link(e: React.MouseEvent<HTMLAnchorElement>, p = "", round = "") {
    follow(e, href(p, round));
  }
  const adoptGoogleSession = useCallback((session: string | null) => {
    const next = session || "";
    if (token === next) return true;
    saveToken(next);
    setToken(next);
    setUser(null);
    setConnected(false);
    return false;
  }, [token]);
  const load = useCallback(async () => {
    const ticket = ++seq.current;
    setLoading(true);
    setListError("");
    try {
      const cfg = await api.config();
      if (ticket !== seq.current) return;
      setConfig(cfg);
      if (!token && ["local", "protected"].includes(cfg.authMode)) {
        const result = cfg.authMode === "protected" ? await api.protected() : await api.local("reviewer");
        if (ticket !== seq.current) return;
        saveToken(result.token);
        setToken(result.token);
        return;
      }
      const route = new URL(location.href);
      const vercelSignIn = route.searchParams.get("vercelSignIn");
      if (cfg.authMode === "google" && !isSubmit) {
        const session = reviewPage ? { token: await reviewGoogleSession(api) } : await api.request<{ token: string | null }>("/auth/google/session", {});
        if (ticket !== seq.current) return;
        if (!adoptGoogleSession(session.token)) return;
      }
      if (!token && cfg.authMode === "vercel-oauth" && vercelSignIn !== "failed") {
        const result = await api.request<{ token: string | null }>("/auth/vercel/session", {});
        if (ticket !== seq.current) return;
        if (result.token) {
          if (vercelSignIn) {
            route.searchParams.delete("vercelSignIn");
            history.replaceState(history.state, "", route);
            setPath(currentPath());
          }
          saveToken(result.token);
          setToken(result.token);
          return;
        }
      }
      setError(!token && cfg.authMode === "vercel-oauth" && vercelSignIn === "failed"
        ? "Sign in with a verified company email on your Vercel account." : "");
      if (token) {
        const me = await api.me();
        if (ticket !== seq.current) return;
        setUser(me);
        if (!isConnect && !reviewPage) {
          try {
            const list = await api.rounds();
            if (ticket !== seq.current) return;
            setRounds(list);
          } catch (e) {
            if (ticket !== seq.current) return;
            if (e instanceof ApiError && e.status === 401) throw e;
            setListError(errText(e));
          }
        }
      }
    } catch (e) {
      if (ticket !== seq.current) return;
      setError(errText(e));
      if ((e as { status?: number }).status === 401) {
        saveToken("");
        setToken("");
        setUser(null);
      }
    } finally {
      if (ticket === seq.current) setLoading(false);
    }
  }, [api, token, isConnect, isSubmit, reviewPage, adoptGoogleSession]);
  useEffect(() => {
    setUser(null);
    setRounds([]);
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  useEffect(() => {
    setDetail(null);
    setMissingRound("");
    setRoundError("");
    if (!token || !roundId || isConnect) return;
    let active = true;
    api
      .batch(roundId)
      .then((b) => {
        if (!active) return;
        if (b.deletedAt) setMissingRound(roundId);
        else setDetail(b);
      })
      .catch((e) => {
        if (!active) return;
        if (e instanceof ApiError && e.status === 404) setMissingRound(roundId);
        else setRoundError(errText(e));
      });
    return () => {
      active = false;
    };
  }, [api, token, roundId, isConnect, roundRetry]);
  useEffect(() => {
    const missingEmail = popupReview && user && !user.email;
    const lostConnection = popupReview && !relayKey;
    if (!user || (!noProject && !missingEmail && !lostConnection) || !hasOpener || !URL.canParse(origin)) return;
    const url = new URL(origin);
    if (url.origin !== origin || !["https:", "http:"].includes(url.protocol)) return;
    window.opener.postMessage({
      type: inlineConnect || popupReview ? "qa-studio-connect-error" : "qa-studio-submit-result",
      state,
      status: missingEmail ? 403 : discoverProject ? 400 : 409,
      error: lostConnection ? "Reconnect from the widget to authorize this preview."
        : missingEmail ? "Sign in with a verified work email before reviewing." : discoverProject
        ? "This preview isn’t registered in QA Studio. Ask the project owner to add its URL."
        : "The selected project no longer accepts this preview. Ask the project owner to check its settings.",
    }, origin);
  }, [user, noProject, hasOpener, origin, state, discoverProject, inlineConnect, popupReview, relayKey]);
  useEffect(() => {
    if (!storage || !connected || !connectValid || !project || !user?.email) return;
    const opener = window.opener;
    let port: MessagePort | undefined;
    let active = true;
    const fail = (message: string) => {
      port?.postMessage({ type: "qa-studio-storage-error", error: message });
      setError(message);
      setConnected(false);
    };
    const receive = async (event: MessageEvent) => {
      if (port || !event.isTrusted || event.source !== opener || event.origin !== origin || event.origin === "null" ||
          event.data?.type !== "qa-studio-storage-channel" || event.data.state !== state ||
          event.data.key !== relayKey || event.ports.length !== 1) return;
      port = event.ports[0];
      port.onmessage = ({ data }) => {
        if (data?.type === "qa-studio-storage-accepted") window.close();
        else if (data?.type === "qa-studio-storage-error") fail("The widget could not save this connection. Check the preview and try again.");
      };
      try {
        if (config?.authMode === "google") {
          const session = await api.request<{ token: string | null }>("/auth/google/session", {});
          if (!active || !adoptGoogleSession(session.token)) return;
        }
        const grant = await api.connectStorage(project.id, origin, event.data.resume);
        if (active) port.postMessage({ type: "qa-studio-storage-connected", grant });
      } catch (error) {
        if (active) fail(errText(error));
      }
    };
    window.addEventListener("message", receive);
    opener.postMessage({ type: "qa-studio-storage-ready", state }, origin);
    const timeout = window.setTimeout(() => fail("The widget did not confirm the connection. Return to the preview and connect again."), 30000);
    return () => {
      active = false;
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
      port?.close();
    };
  }, [api, storage, connected, connectValid, project, user, origin, state, relayKey, config?.authMode, adoptGoogleSession]);
  useEffect(() => {
    if (!connectValid || !user || !project) return;
    if (!isSubmit && !relayApproved) return;
    let sending = false;
    const opener = window.opener;
    const announce = () => opener.postMessage({
      type: "qa-studio-relay-connected",
      state,
      project: { id: project.id, name: project.name, repo: "", branch: project.branch, baseSha: project.baseSha,
        origins: [origin], previewUrl: origin + "/", breakpoints: project.breakpoints },
      user: { ...user, role: "author", scope: { projectId: project.id, origin } },
    }, origin);
    const receive = async (event: MessageEvent) => {
      if (!event.isTrusted || event.origin === "null" || event.origin !== origin || event.source !== opener ||
          event.data?.state !== state) return;
      if (relay && event.data.type === "qa-studio-relay-hello") {
        announce();
        return;
      }
      if (event.data.type !== "qa-studio-submit" || sending || (relay && event.data.key !== relayKey)) return;
      const requestId = event.data.requestId;
      if (relay && (typeof requestId !== "string" || !requestId || requestId.length > 100)) return;
      const reply = { type: "qa-studio-submit-result", state, ...(relay ? { requestId } : {}) };
      if (relay && event.data.reviewerId !== user.id) {
        opener.postMessage({ ...reply, status: 401, error: "The signed-in reviewer changed. Reconnect to submit." }, origin);
        return;
      }
      const parsed = batchInputSchema.strict().safeParse(event.data.batch);
      if (!parsed.success || parsed.data.projectId !== project.id ||
          parsed.data.annotations.some(a => new URL(a.capture.url).origin !== origin)) {
        opener.postMessage({ ...reply, status: 400, error: "This round does not match the connected preview." }, origin);
        return;
      }
      sending = true;
      setBusy("submit");
      try {
        if (discoverProject && project.baseSha &&
            parsed.data.annotations.some((item) => item.capture.revision !== project.baseSha))
          throw new ApiError("This project requires a specific build revision. Use its QA Studio widget to submit these drafts.", 400);
        const saved = await api.submit(parsed.data);
        const receipt: ProtectedReceipt = {
          id: saved.id,
          projectId: saved.projectId,
          annotationIds: saved.annotations.map((item) => item.id),
        };
        opener.postMessage({ ...reply, batch: receipt }, origin);
        setError("");
        if (!relay) setConnected(true);
      } catch (error) {
        const message = errText(error);
        setError(message);
        opener.postMessage({
          ...reply,
          error: message,
          status: error instanceof ApiError ? error.status : undefined,
        }, origin);
      } finally {
        sending = false;
        setBusy("");
      }
    };
    window.addEventListener("message", receive);
    let presence: number | undefined;
    if (relay) {
      announce();
      presence = window.setInterval(() => {
        if (opener.closed) window.clearInterval(presence);
        else opener.postMessage({ type: "qa-studio-relay-ready", state }, origin);
      }, 1000);
    } else opener.postMessage({
      type: "qa-studio-submit-ready",
      state,
      ...(discoverProject ? { projectId: project.id, breakpoints: project.breakpoints } : {}),
    }, origin);
    return () => {
      window.clearInterval(presence);
      window.removeEventListener("message", receive);
    };
  }, [isSubmit, relay, relayKey, relayApproved, connectValid, user, project, api, origin, state, discoverProject]);
  const acceptAuth = useCallback((result: { token: string; user: User }) => {
    saveToken(result.token);
    setToken(result.token);
    setError("");
  }, []);
  const googleCredential = useCallback(
    (credential: string) => {
      setBusy("auth");
      new Api()
        .google(credential)
        .then(result => {
          acceptAuth(result);
          if (signInToConnect && result.user.email) setConnected(true);
        })
        .catch((e) => setError(errText(e)))
        .finally(() => setBusy(""));
    },
    [acceptAuth, signInToConnect],
  );
  const googleError = useCallback((value: string) => setError(value), []);
  async function logout() {
    if (config?.authMode === "vercel-oauth" || config?.authMode === "google") {
      const provider = config.authMode === "google" ? "google" : "vercel";
      try { await api.request(`/auth/${provider}/logout`, {}); }
      catch (e) { setError(errText(e)); return; }
    }
    saveToken("");
    setToken("");
    setUser(null);
    setConnected(false);
    setRounds([]);
    setDetail(null);
    setCopyText("");
    setHandoffError("");
  }
  async function copy(text: string, message = "Comment report copied") {
    setCopyText("");
    setNotice("");
    try {
      await navigator.clipboard.writeText(text);
      setNotice(message);
    } catch {
      setCopyText(text);
      requestAnimationFrame(() => {
        copyField.current?.focus();
        copyField.current?.select();
      });
    }
  }
  async function createProject(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy("project");
    setError("");
    try {
      const p = await api.createProject({
        name: name.trim(),
        repoName: newRepo,
        linearIssue: newIssue.trim(),
        previewUrl: url.trim(),
        origins: origins.split(/\s+/).filter(Boolean),
      });
      setConfig((c) => (c ? { ...c, projects: [...c.projects, p] } : c));
      setName("");
      setNewRepo("");
      setNewIssue("");
      setUrl("");
      setOrigins("");
      navigate(p.id);
      checkPreview(p.id);
      setNotice("Project created");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy("");
    }
  }
  async function updateProject(e:React.FormEvent) {
    e.preventDefault();
    if (!project || busy) return;
    const requestedPath = currentPath();
    setBusy("settings");
    setError("");
    try {
      const next=await api.updateProject(project.id,{name:project.name,repoName,linearIssue:projectIssue.trim(),previewUrl:preview.trim(),origins:allow.split(/\s+/).filter(Boolean)});
      const repoChanged = next.repoName !== project.repoName || next.repo !== project.repo;
      const issueChanged = next.linearIssue !== project.linearIssue;
      setConfig(c=>c?{...c,projects:c.projects.map(p=>p.id===next.id?{...next,archivedAt:p.archivedAt}:p)}:c);
      if (repoChanged || issueChanged) {
        setRounds((rows) => rows.map((r) => {
          if (r.projectId !== next.id) return r;
          const linearIssue = r.linearIssueOverride || next.linearIssue;
          if (!repoChanged && linearIssue === r.linearIssue) return r;
          return { ...r, linearIssue, pullRequest: undefined };
        }));
        void load();
      }
      if (requestedPath !== currentPath()) return;
      setPreview(next.previewUrl);
      setAllow(next.origins.join("\n"));
      setRepoName(next.repoName ?? "");
      setProjectIssue(next.linearIssue ?? "");
      if (issueRoute && !roundView && issuePath(next, next.linearIssue) !== issueRoute) {
        const nextPath = issuePath(next, next.linearIssue);
        history.replaceState(null, "", nextPath ? keepLivePath(nextPath) : legacyPath(next.id));
        setPath(currentPath());
      }
      checkPreview(next.id);
      setNotice("Preview settings saved");
    } catch (e) {
      if (requestedPath === currentPath()) setError(errText(e));
    } finally {
      setBusy("");
    }
  }
  async function setProjectArchived() {
    if (!project || busy || loading) return;
    const requestedPath = currentPath();
    setBusy("project-archive");
    setError("");
    setNotice("");
    try {
      const next = await api.setProjectArchived(project.id, !project.archivedAt);
      setConfig((current) => current && {
        ...current,
        projects: current.projects.map((item) => item.id === next.id ? next : item),
      });
      if (requestedPath === currentPath()) {
        setNotice(next.archivedAt ? "Project archived" : "Project restored");
      }
    } catch (e) {
      if (requestedPath === currentPath()) setError(errText(e));
    } finally {
      setBusy("");
    }
  }
  async function saveRoundIssue(url: string) {
    if (!detail || busy) return;
    const route = currentPath();
    setBusy("issue");
    setIssueError("");
    try {
      const next = await api.setLinearIssue(detail.id, url.trim());
      const previousIssue = rounds.find((r) => r.id === next.id)?.linearIssue;
      setRounds((rows) => rows.map((r) => r.id === next.id ? {
        ...r,
        linearIssue: next.linearIssue,
        linearIssueOverride: next.linearIssueOverride,
        pullRequest: r.linearIssue === next.linearIssue ? r.pullRequest : undefined,
      } : r));
      if (next.linearIssue !== previousIssue || next.linearIssue !== detail.linearIssue) void load();
      if (route !== currentPath()) return;
      setDetail(next);
      setEditingIssue("");
      const pretty = roundPath(next, project);
      const nextPath = pretty ? keepLivePath(pretty) : legacyPath(next.projectId, next.id);
      if (nextPath !== currentPath()) {
        history.replaceState(null, "", nextPath);
        setPath(currentPath());
      }
      setNotice("Linear issue saved");
    } catch (e) {
      if (route === currentPath()) setIssueError(errText(e));
    } finally {
      setBusy("");
    }
  }
  async function removeRound() {
    if (!detail || busy) return;
    setBusy("delete");
    setError("");
    try {
      await api.removeRound(detail.id);
      setRounds(rows => rows.filter(r => r.id !== detail.id));
      if (loading) void load();
      setDetail(null);
      navigate(detail.projectId);
      setNotice("Round deleted");
    } catch (e) { setError(errText(e)); }
    finally { setBusy(""); }
  }
  async function restoreArchived() {
    if (!detail?.archivedAt || busy) return;
    const path = currentPath();
    setBusy("restore");
    setError("");
    try {
      const restored = await api.restoreArchived(detail.id);
      if (currentPath() === path) {
        setDetail(restored);
        setNotice("Round restored to the desk.");
      }
      void load();
    } catch (e) {
      if (currentPath() === path) setError(errText(e));
    } finally {
      setBusy("");
    }
  }
  async function approve() {
    if (!detail || busy) return;
    const route = currentPath();
    setBusy("approve");
    setHandoffError("");
    setNotice("");
    try {
      const next = await api.approve(detail);
      if (route === currentPath()) setDetail(next);
      setRounds((list) =>
        list.map((r) =>
          r.id === next.id
            ? {
                ...r,
                status: next.status,
                approvedBy: next.approvedBy,
                approvedAt: next.approvedAt,
              }
            : r,
        ),
      );
      if (loading) void load();
      if (route === currentPath()) setNotice("Round approved. You can now copy it for an agent.");
    } catch (e) {
      if (route === currentPath()) setHandoffError(errText(e));
    } finally {
      setBusy("");
    }
  }
  async function copyRound() {
    if (!detail?.approvedAt || user?.role !== "reviewer" || busy) return;
    const route = currentPath();
    setBusy("copy");
    setHandoffError("");
    setNotice("");
    setCopyText("");
    const json = api.roundJson(detail.id).then((file) => JSON.stringify(file, null, 2));
    try {
      // Start the clipboard write in the click gesture, before the export request finishes.
      if (typeof ClipboardItem === "function" && navigator.clipboard?.write) {
        const blob = json.then((text) => new Blob([text], { type: "text/plain" }));
        void blob.catch(() => {});
        try {
          await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
          if (route === currentPath()) {
            setCopyText("");
            setNotice("Round copied. Paste it into your agent.");
          }
          return;
        } catch {
          // Reuse the same response for browsers that deny clipboard access.
        }
      }
      const text = await json;
      if (route === currentPath()) await copy(text, "Round copied. Paste it into your agent.");
    } catch (e) {
      if (route === currentPath()) setHandoffError(errText(e));
    } finally {
      setBusy("");
    }
  }
  async function connect() {
    if (!connectValid || !project || !user || busy) return;
    if (popupReview) {
      if (!user.email) return;
      if (storage && !config?.storageSubmissions) {
        setError("Private submissions are unavailable. Ask the Studio owner to check its storage.");
        return;
      }
      setError("");
      setConnected(true);
      if (relay) window.opener.focus();
      return;
    }
    setBusy("connect");
    try {
      if (direct && config?.authMode === "google") {
        const session = await api.request<{ token: string | null }>("/auth/google/session", {});
        if (!adoptGoogleSession(session.token)) return;
      }
      const grant = await api.connect(project.id, origin, inlineConnect ? true : undefined);
      window.opener.postMessage(
        { type: "qa-studio-connected", state, token: grant.token,
          authenticatedSubmitUrl: inlineConnect ? config?.authenticatedSubmitUrl : undefined,
          project: { ...project, repo: "", repoName: undefined, origins: [origin] },
          user: { ...user, role: "author", scope: { projectId: project.id, origin } } },
        origin,
      );
      setConnected(true);
      window.close();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy("");
    }
  }
  const deskTheme = { theme: dashboardTheme, setTheme: setDashboardTheme };
  const waitingForUser = !user && (config?.authMode === "local" || config?.authMode === "protected" ||
    ((config?.authMode === "vercel-oauth" || config?.authMode === "google") && (loading || Boolean(token))) ||
    (showDesk && Boolean(token)));
  if (showDesk && !error && (!config || waitingForUser)) {
    return <DashboardLoading theme={dashboardTheme} />;
  }
  if (!config || waitingForUser)
    return (
      <DeskGate {...deskTheme} title={error ? "QA Studio is unavailable" : "Opening QA Studio"}
        description={error && <p role="alert">{error}</p>}>
        {error && <button className="button" onClick={() => { setError(""); void load(); }} disabled={loading}>
          {loading ? "Loading…" : "Try again"}
        </button>}
      </DeskGate>
    );
  const useVercelLogin = config.authMode === "vercel-oauth";
  if (!user && (useVercelLogin || (config.authMode === "google" && config.googleClientId))) {
    return (
      <DeskGate {...deskTheme} title={reviewPilot ? "Review Identity V2" : isConnect ? "Connect this preview" : "Sign in"}
        description={<p>{useVercelLogin
          ? "Use the Vercel account linked to your work email."
          : reviewPilot ? "Sign in with your Mangomint Google account to review GROW-130."
          : signInToConnect
            ? `Sign in to connect this preview at ${origin}. Your email will appear on feedback you submit.`
          : isConnect ? "Use your company Google account to continue."
            : "Use your company Google account to open Review desk."}</p>}>
        {useVercelLogin ? (
          <form action="/api/auth/vercel/start" method="post">
                <input type="hidden" name="returnTo" value={currentPath() + (popupReview ? location.hash : "")} />
            <button className="button primary" type="submit">Sign in with Vercel</button>
          </form>
        ) : config.googleClientId && (
          <GoogleSignIn
            clientId={config.googleClientId}
            theme={dashboardTheme}
            onCredential={googleCredential}
            onError={googleError}
          />
        )}
        {busy === "auth" && <p role="status">Signing in…</p>}
        {error && <p role="alert" className="desk-sign-in-error">{error}</p>}
      </DeskGate>
    );
  }
  if (!user)
    return (
      <DeskGate {...deskTheme} title={isConnect ? "Connect this preview" : "Review the next round"}
        description={<p>Set up private storage and company sign-in to open this workspace.</p>}>
        {error && <p role="alert" className="desk-sign-in-error">{error}</p>}
      </DeskGate>
    );
  if (reviewPage) return <ReviewStart {...deskTheme} api={api} user={user} project={reviewPilot && config.authMode === "google" && config.storageSubmissions ? project : undefined} />;
  if (isConnect) {
    const email = connectValid && !isSubmit ? user.email : "";
    return (
      <DeskGate {...deskTheme}
        title={chooseProject ? "Choose a project"
              : !connectValid ? "This preview cannot connect"
              : isSubmit ? connected ? "Round submitted" : "Submitting round…"
              : connected ? storage ? "Connecting preview…" : "Preview connected" : "Connect this preview"}
        description={email ? (
          <p id="connect-feedback">Feedback for {project?.name} will be saved under <strong>{email}</strong>.</p>
        ) : <p>{chooseProject ? "More than one project uses this preview."
              : popupReview && !relayKey ? "Reconnect from the widget to authorize this preview."
              : popupReview && connectValid ? `${project?.name} · ${user.email || "A verified work email is required."}`
              : connectValid ? `${project?.name} · ${user.name}`
              : noProject ? "Ask the project owner to add this preview URL."
              : "Open the connection from an allowed project preview"}</p>}>
        {relay && connected && <p>Keep this window open while you review. Submit QA will save your comments from the widget.</p>}
        {error && (
          <p role="alert" className="desk-sign-in-error">
            {error}
          </p>
        )}
        {chooseProject && choices.map((choice) => (
          <button
            key={choice.id}
            className="button"
            onClick={() => setSubmitChoice(choice.id)}
          >
            {choice.name}{choice.linearIssue && ` · ${linearIssueKey(choice.linearIssue)}`}
          </button>
        ))}
        {!isSubmit && (
          <button
            className="button primary"
            aria-describedby={email ? "connect-feedback" : undefined}
            disabled={!connectValid || connected || Boolean(busy) || (popupReview && !user.email)}
            onClick={() => void connect()}
          >
            {busy || (storage && connected) ? "Connecting…" : connected ? "Connected" : "Connect preview"}
          </button>
        )}
      </DeskGate>
    );
  }
  const viewError = error || (roundView ? roundError : listError);
  const showCounts = Boolean(rounds.length) || (!loading && !listError);
  const projectIssuePath = issuePath(project, project?.linearIssue);
  const replayUrl = !detail ? "" : (mock
    ? mock.playback[detail.projectId]
    : hostedReplay(detail, config.projects.find(p => p.id === detail.projectId)));
  const showReplay = Boolean(replayUrl) && evidenceRound !== detail?.id && unavailableRound !== detail?.id;
  const detailRounds = detail ? desk.inScope({ projectId: detail.projectId }).map((round) => ({
    id: round.id,
    comments: round.comments,
    number: desk.number(round.id) ?? 0,
  })).sort((a, b) => a.number - b.number) : [];
  const repoGroups = new Map<string, Project[]>();
  const otherProjects: Project[] = [];
  const archivedProjects: Project[] = [];
  for (const p of config.projects) {
    if (p.archivedAt) {
      if (!activeRepo || p.repoName === activeRepo) archivedProjects.push(p);
      continue;
    }
    if (!p.repoName) {
      otherProjects.push(p);
      continue;
    }
    const projects = repoGroups.get(p.repoName) || [];
    projects.push(p);
    repoGroups.set(p.repoName, projects);
  }
  const scoped = desk.inScope({ projectId, issue: roundView ? undefined : issueRoute, repo: activeRepo });
  const breadcrumbRepo = activeRepo || project?.repoName;
  const archiveToggleHref = archiveView ? (activeRepo ? repoHref(activeRepo) : href()) : archiveHref();
  function projectLink(p: Project) {
    return (
      <a
        className="nav-row"
        key={p.id}
        title={projectName(p)}
        aria-current={p.id === projectId ? "page" : undefined}
        href={href(p.id)}
        onClick={(e) => link(e, p.id)}
      >
        <Folder size={16} aria-hidden="true" />
        <span>{projectName(p)}</span>
        {showCounts && <span className="nav-count">{desk.count(p.id)}</span>}
      </a>
    );
  }
  const install = project
    ? `import { QAStudio } from "qa-studio";

<QAStudio studio={{
  url: ${JSON.stringify(location.origin)},
  project: ${JSON.stringify(project.id)}
}} />`
    : "";
  return (
    <div className="studio dashboard-desk" data-theme={dashboardTheme}>
      <a className="skip-link" href="#studio-main">
        Skip to rounds
      </a>
      <aside className="studio-nav">
        <a className="studio-brand" href={href()} onClick={(e) => link(e)}>
          <span className="brand">QA Studio</span>
        </a>
        <button className="button desk-project-toggle" type="button" ref={projectsButton}
          aria-expanded={projectsOpen} aria-controls="studio-projects" onClick={() => setProjectsOpen(!projectsOpen)}>
          <Folder size={16} aria-hidden="true" />
          <span>{project && !project.archivedAt ? projectName(project) : activeRepo || "Projects"}</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
        <div className="project-menu">
          <nav id="studio-projects" aria-label="Projects" onKeyDown={(event) => {
            if (event.key === "Escape" && projectsOpen && projectsButton.current?.offsetWidth) {
              setProjectsOpen(false);
              projectsButton.current.focus();
            }
          }}>
            <a
              className="nav-row"
              aria-current={!projectId && !issueRoute && !activeRepo && !archiveView ? "page" : undefined}
              href={href()}
              onClick={(e) => link(e)}
            >
              <Inbox size={16} aria-hidden="true" />
              <span>All rounds</span>
              {showCounts && <span className="nav-count">{desk.count()}</span>}
            </a>
            <div className="nav-label">Projects</div>
            {[...repoGroups].map(([repo, projects]) => (
              <div className="nav-repo" key={repo} role="group" aria-label={repo}>
                <a className="nav-row nav-repo-name" href={repoHref(repo)}
                  aria-current={repo === activeRepo && !archiveView ? "page" : undefined}
                  onClick={(e) => follow(e, repoHref(repo))}>
                  <span>{repo}</span>
                  {showCounts && <span className="nav-count">{desk.inScope({ repo }).length}</span>}
                </a>
                <div className="nav-repo-links">{projects.map(projectLink)}</div>
              </div>
            ))}
            {otherProjects.map(projectLink)}
            {!repoGroups.size && !otherProjects.length && (
              <p className="nav-empty">{config.projects.length ? "No active projects" : "Your projects will appear here"}</p>
            )}
          </nav>
        </div>
        {mock ? <div className="studio-account">
          <div><strong>Prototype</strong><span>Changes reset on reload</span>
          <button className="text-button" onClick={() => location.reload()}>Reset</button></div>
        </div> : config.authMode !== "local" && <div className="studio-account">
          <strong>{user.name}</strong>
          <button className="icon-button" aria-label="Sign out" onClick={logout}><LogOut size={16}/></button>
        </div>}
      </aside>
      <main id="studio-main" className={showDesk && projectRefs ? "studio-main project-desk" : "studio-main"} tabIndex={-1}>
        {(breadcrumbRepo || project || roundView || issueRoute || archiveView) && <nav className="studio-breadcrumb" aria-label="Breadcrumb">
          <a href={href()} onClick={(e) => link(e)}>
            All rounds
          </a>
          {breadcrumbRepo && (
            <>
              <ChevronRight size={14} aria-hidden="true" />
              <a href={repoHref(breadcrumbRepo)} onClick={(e) => follow(e, repoHref(breadcrumbRepo))}
                aria-current={activeRepo && !archiveView ? "page" : undefined}>
                {breadcrumbRepo}
              </a>
            </>
          )}
          {archiveView && <>
            <ChevronRight size={14} aria-hidden="true" />
            <a href={archiveHref()} onClick={(e) => follow(e, archiveHref())} aria-current="page">Archived projects</a>
          </>}
          {project && (
            <>
              <ChevronRight size={14} aria-hidden="true" />
              <a href={href(project.id)} onClick={(e) => link(e, project.id)}
                aria-current={!roundView && !issueRoute ? "page" : undefined}>
                {projectName(project)}
              </a>
            </>
          )}
          {roundView && (
            <>
              {detail?.linearIssue && issuePath(project ?? detail.project, detail.linearIssue) && (
                <>
                  <ChevronRight size={14} />
                  <a href={keepLivePath(issuePath(project ?? detail.project, detail.linearIssue))}
                    onClick={(e) => follow(e, keepLivePath(issuePath(project ?? detail.project, detail.linearIssue)))}>
                    {linearIssueKey(detail.linearIssue)}
                  </a>
                </>
              )}
              <ChevronRight size={14} />
              <span aria-current="page">{roundLabel(roundId)}</span>
            </>
          )}
        </nav>}
        <Reveal open={Boolean(viewError)}>
          <div className="error-box" role="alert">
            {viewError}
            <button className="text-button" onClick={() => {
              if (roundView && roundError && !error) setRoundRetry((n) => n + 1);
              else void load();
            }}>
              Retry
            </button>
          </div>
        </Reveal>
        {!roundView && <div role="status" aria-live="polite" aria-atomic="true">
          <Reveal open={Boolean(notice)}><p className="studio-notice">{notice}</p></Reveal>
        </div>}
        {!roundView ? (
          <>
            <header className="studio-heading">
              <div>
                <h1>{title}</h1>
                {project && <div className="desk-project-meta">
                  {projectRefs && <ReviewLinks {...projectRefs} />}
                  {projectIssuePath && !issueRoute && (
                    <a href={keepLivePath(projectIssuePath)} onClick={(e) => follow(e, keepLivePath(projectIssuePath))}>
                      Issue rounds
                    </a>
                  )}
                  <span>{new URL(project.previewUrl).host}</span>
                  {project.archivedAt && <span>Archived</span>}
                </div>}
              </div>
              <div className="studio-actions">
                <button
                  className="icon-button"
                  aria-label="Refresh rounds"
                  disabled={loading || busy === "project-archive"}
                  onClick={() => void load()}
                >
                  <RefreshCw size={16} />
                </button>
                {!projectId && !issueRoute && (archiveView || archivedProjects.length > 0) && (
                  <a className="button" href={archiveToggleHref} onClick={(e) => follow(e, archiveToggleHref)}>
                    {archiveView ? "Back to rounds" : "Archived projects"}
                  </a>
                )}
                {project && (
                  <a
                    className="button"
                    href={previewUrl(project)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open preview
                    <ArrowUpRight size={16} />
                  </a>
                )}
                {project && !issueRoute && user.role === "reviewer" && !user.scope && (
                  <button
                    className="button"
                    type="button"
                    aria-disabled={Boolean(busy) || loading}
                    aria-busy={busy === "project-archive"}
                    onClick={() => void setProjectArchived()}
                  >
                    {project.archivedAt ? "Restore project" : "Archive project"}
                  </button>
                )}
                {!archiveView && user.role === "reviewer" && (
                  <button
                    className="button primary"
                    disabled={loading}
                    id="new-project"
                    aria-expanded={creating}
                    onClick={() => setCreating(!creating)}
                  >
                    <Plus size={16} />
                    New project
                  </button>
                )}
              </div>
            </header>
            <Reveal open={creating && !archiveView}>
              <form className="project-form" onSubmit={createProject}>
                <h2>New project</h2>
                <div className="project-fields">
                  <label>
                    Project name
                    <input
                      data-reveal-focus
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                      maxLength={160}
                      placeholder="Website"
                    />
                  </label>
                  <label>
                    Repository name (optional)
                    <input value={newRepo} onChange={(e) => setNewRepo(e.target.value)} maxLength={100} />
                  </label>
                  <label>
                    Linear issue URL (optional)
                    <input type="url" maxLength={4000} value={newIssue} onChange={(e) => setNewIssue(e.target.value)} />
                  </label>
                  <label className="project-preview-url">
                    Preview URL
                    <input
                      type="url"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      required
                      placeholder="https://preview.example.com"
                    />
                  </label>
                </div>
                <details className="studio-disclosure">
                  <summary>Other preview origins</summary>
                  <label>
                    One origin per line
                    <textarea
                      value={origins}
                      onChange={(e) => setOrigins(e.target.value)}
                      placeholder="https://another-preview.example.com"
                    />
                  </label>
                </details>
                <div className="studio-actions">
                  <button
                    className="button primary"
                    type="submit"
                    disabled={Boolean(busy)}
                  >
                    {busy === "project" ? "Creating…" : "Create project"}
                  </button>
                  <button
                    className="button"
                    type="button"
                    onClick={() => { setCreating(false); document.getElementById("new-project")?.focus(); }}
                  >
                    Cancel
                  </button>
                  {config.authMode === "local" && (
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => setUrl(location.origin + "/prototype/")}
                    >
                      Use the local sandbox
                    </button>
                  )}
                </div>
              </form>
            </Reveal>
            {canCheckPreview && project && previewCheck?.projectId === project.id && preview.trim() === savedPreview && (
              <PreviewReplayCheck key={`${project.id}:${savedPreview}:${previewCheck.attempt}`} project={project} />
            )}
            {project && (!mock || user.role === "reviewer") && (
              <details key={`${project.id}:${path}`} className="studio-install studio-disclosure" onToggle={(event) => {
                if (event.currentTarget.open) checkPreview(project.id);
              }}>
                <summary>{mock ? "Project settings" : "Connect this project"}</summary>
                {!mock && (
                  <>
                    <p>Install the package, then add this to your preview layout</p>
                    <pre><code>{install}</code></pre>
                  </>
                )}
                {user.role === "reviewer" && <form className="preview-settings" onSubmit={updateProject}>
                  <label>Repository name (optional)<input value={repoName} onChange={(e) => setRepoName(e.target.value)} maxLength={100} /></label>
                  <label>Linear issue URL (optional)<input type="url" maxLength={4000} value={projectIssue} onChange={(e) => setProjectIssue(e.target.value)} /></label>
                  <label>Preview URL<input type="url" required value={preview} onChange={e=>setPreview(e.target.value)}/></label>
                  <label>Allowed preview origins<textarea required value={allow} onChange={e=>setAllow(e.target.value)}/></label>
                  <button className="button small" type="submit" disabled={Boolean(busy)}>{busy === "settings" ? "Saving…" : "Save preview settings"}</button>
                </form>}

                {project.origins.includes(location.origin) && (
                  <a
                    className="button small"
                    href={`/prototype/?${new URLSearchParams({
                      qaProject: project.id,
                    })}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Try the widget
                  </a>
                )}
              </details>
            )}
            {archiveView ? (
              <>
                <div className="desk-intro">
                  <p>Open an archived project to see its saved rounds.</p>
                  <DeskTheme {...deskTheme} />
                </div>
                <div className="desk-queue">
                  {archivedProjects.length ? (
                    <ul className="desk-round-list" role="list">
                      {archivedProjects.map((p) => {
                        const count = desk.count(p.id);
                        return (
                          <li key={p.id}>
                            <a className="desk-archived-project" href={href(p.id)} onClick={(e) => link(e, p.id)}>
                              <span>
                                <strong>{projectName(p)}</strong>
                                {!activeRepo && p.repoName && <small>{p.repoName}</small>}
                              </span>
                              {showCounts && <span>{count} {count === 1 ? "round" : "rounds"}</span>}
                              <ChevronRight size={16} aria-hidden="true" />
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  ) : <div className="studio-empty"><p>No archived projects</p></div>}
                </div>
              </>
            ) : <Dashboard
              key={`${path}:${deskVisit}`}
              ref={deskFilters}
              theme={dashboardTheme}
              setTheme={setDashboardTheme}
              createProject={!config.projects.length && user.role === "reviewer" ? () => setCreating(true) : undefined}
              rounds={scoped}
              groupByProject={Boolean(activeRepo)}
              projectRefs={projectRefs}
              loading={loading}
              href={href}
              follow={(event, next) => follow(event, next, event.currentTarget.id)}
              projectName={projectName}
              roundLabel={roundLabel}
              date={date}
              Status={Status}
            />}
          </>
        ) : detail && detail.id === roundId ? (
          <article className="round-detail">
            <header className="studio-heading">
              <div>
                <h1 ref={focusRoundHeading} tabIndex={-1}>{detail.title}</h1>
              </div>
              <div className="studio-actions">
                {replayUrl && !mock && (
                  <button className="button" type="button" onClick={() => {
                    changeLayout(reviewPanel.current, () => {
                      setUnavailableRound("");
                      setEvidenceRound(showReplay ? detail.id : "");
                    });
                  }}>
                    {showReplay ? "Saved evidence" : "Live replay"}
                  </button>
                )}
                <a
                  className="button"
                  href={previewUrl(project || detail.project, detail.annotations[0]?.capture.url)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open preview
                  <ArrowUpRight size={16} aria-hidden="true" />
                </a>
                {user.role === "reviewer" && !["queued", "running"].includes(detail.status) && (
                  <>
                    <button
                      type="button"
                      className="button round-more"
                      id="round-actions-button"
                      aria-label="Round actions"
                      title="Round actions"
                      popoverTarget="round-actions"
                      disabled={Boolean(busy)}
                      onClick={(event) => {
                        if (CSS.supports("position-area: block-end span-inline-start")) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        roundActions.current?.style.setProperty("--round-actions-top", `${rect.bottom + 8}px`);
                        roundActions.current?.style.setProperty("--round-actions-right", `${window.innerWidth - rect.right}px`);
                      }}
                    >
                      <Ellipsis size={16} aria-hidden="true" />
                    </button>
                    <div id="round-actions" className="round-actions-popover" popover="auto" ref={roundActions}>
                      <button
                        type="button"
                        className="button round-issue-action"
                        popoverTarget="round-actions"
                        popoverTargetAction="hide"
                        disabled={Boolean(busy)}
                        onClick={() => {
                          setIssueError("");
                          setRoundIssue(detail.linearIssueOverride || detail.linearIssue || "");
                          setEditingIssue(detail.id);
                        }}
                      >
                        {detail.linearIssue ? "Change Linear issue" : "Add Linear issue"}
                      </button>
                      <button
                        type="button"
                        className="button"
                        popoverTarget="round-actions"
                        popoverTargetAction="hide"
                        disabled={Boolean(busy)}
                        onClick={() => void removeRound()}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                        Delete round
                      </button>
                    </div>
                  </>
                )}
              </div>
            </header>
            <div className="desk-intro">
              <p className="round-state desk-status">
                <Status
                  status={detail.status}
                  label={detail.status === "approved" && detail.approvedBy?.name
                    ? `Approved by ${detail.approvedBy.name}`
                    : undefined}
                />
                <span>{detail.author.name}{detail.author.email && detail.author.email !== detail.author.name && ` · ${detail.author.email}`} · {date(detail.createdAt)}</span>
                <span>{detail.annotations.length} {detail.annotations.length === 1 ? "comment" : "comments"}</span>
                {detail.archivedAt && <span>Archived after PR merge</span>}
                {detail.archivedAt && user.role === "reviewer" && (
                  <button className="text-button" type="button" disabled={Boolean(busy)} onClick={() => void restoreArchived()}>
                    {busy === "restore" ? "Restoring…" : "Restore to desk"}
                  </button>
                )}
                {detail.linearIssue && (
                  <a href={detail.linearIssue} target="_blank" rel="noopener noreferrer">
                    {linearIssueKey(detail.linearIssue)}
                  </a>
                )}
              </p>
              <DeskTheme {...deskTheme} />
            </div>
            <Reveal key={detail.id} open={editingIssue === detail.id && user.role === "reviewer"}>
              <form className="project-form" onSubmit={(e) => { e.preventDefault(); void saveRoundIssue(roundIssue); }}>
                <label>
                  Linear issue URL
                  <input type="url" maxLength={4000} required data-reveal-focus value={roundIssue} onChange={(e) => setRoundIssue(e.target.value)} />
                </label>
                <Reveal open={Boolean(issueError)}><p role="alert">{issueError}</p></Reveal>
                <div className="studio-actions">
                  <button type="submit" className="button primary" disabled={Boolean(busy)}>
                    {busy === "issue" ? "Saving…" : "Save Linear issue"}
                  </button>
                  {detail.linearIssueOverride && (
                    <button type="button" className="button" disabled={Boolean(busy)} onClick={() => void saveRoundIssue("")}>
                      Use project issue
                    </button>
                  )}
                  <button type="button" className="button" onClick={() => { setEditingIssue(""); document.getElementById("round-actions-button")?.focus(); }}>Cancel</button>
                </div>
              </form>
            </Reveal>
            {user.role === "reviewer" && (detail.status === "submitted" || detail.approvedAt) && (
              <section className="round-handoff" aria-labelledby="agent-handoff-title">
                <div>
                  <h2 id="agent-handoff-title">Agent handoff</h2>
                  <p role="status">
                    {notice || (detail.approvedAt
                      ? "Copy all comments and evidence as JSON"
                      : "Approve this round to copy all comments and evidence")}
                  </p>
                  <Reveal open={Boolean(handoffError)}><p className="handoff-error" role="alert">{handoffError}</p></Reveal>
                </div>
                <button
                  type="button"
                  className="button primary"
                  aria-disabled={Boolean(busy)}
                  aria-busy={busy === "approve" || busy === "copy"}
                  onClick={() => void (detail.approvedAt ? copyRound() : approve())}
                >
                  {detail.approvedAt
                    ? <Clipboard size={16} aria-hidden="true" />
                    : <Check size={16} aria-hidden="true" />}
                  {busy === "approve" ? "Approving…" : busy === "copy" ? "Copying…" :
                    detail.approvedAt ? "Copy round for agent" : "Approve round"}
                </button>
              </section>
            )}
            {(user.role !== "reviewer" || (detail.status !== "submitted" && !detail.approvedAt)) && (
              <div role="status"><Reveal open={Boolean(notice)}><p className="studio-notice">{notice}</p></Reveal></div>
            )}
            {mock && !mock.playback[detail.projectId] && mock.sources[detail.id] && (
              <p className="round-source">
                <a href={mock.sources[detail.id]} target="_blank" rel="noreferrer">
                  View original JSON <ArrowUpRight size={12} aria-hidden="true" />
                </a>
              </p>
            )}
            <Reveal open={Boolean(copyText)}>
              <label className="copy-fallback">
                Copy manually. Your browser blocked clipboard access.
                <textarea
                  ref={copyField}
                  readOnly
                  value={copyText}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </label>
            </Reveal>
            <div ref={reviewPanel} data-resize>
              {detailRounds.length > 0 && <div className="round-switcher" role="group" aria-label="QA round">
                {detailRounds.map((round) => <button key={round.id} className="button small" type="button"
                  aria-pressed={round.id === detail.id} onClick={() => {
                    if (round.id !== detail.id) navigate(detail.projectId, round.id);
                  }}>
                  Round {round.number} <span>{round.comments} {round.comments === 1 ? "comment" : "comments"}</span>
                </button>)}
              </div>}
              {showReplay ? (
                <LiveReview
                  key={detail.id + replayUrl}
                  batch={detail}
                  url={replayUrl}
                  source={mock?.sources[detail.id]}
                  onUnavailable={previewUnavailable}
                  order={commentOrder}
                  setOrder={setCommentOrder}
                />
              ) : <section className="round-comments" aria-label="Comments">
                {unavailableRound === detail.id && <p role="status">The live preview couldn’t connect. Showing saved evidence.</p>}
                <CommentSort order={commentOrder} setOrder={setCommentOrder} />
                {orderedComments(detail.annotations, commentOrder).map(({ item, index }) => (
                  <Comment
                    item={item}
                    index={index}
                    key={item.id}
                    copy={(text) => void copy(text)}
                  />
                ))}
              </section>}
              {!showReplay && <details className="round-history studio-disclosure">
                <summary>Round history</summary>
                <ol>
                  {detail.events.map((e, i) => (
                    <li key={i}>
                      <span>{e.text}</span>
                      <time dateTime={e.at}>{date(e.at)}</time>
                    </li>
                  ))}
                </ol>
              </details>}
            </div>
          </article>
        ) : (roundId ? missingRound === roundId : !loading) ? (
          <div className="studio-empty">
            <h1 ref={focusRoundHeading} tabIndex={-1}>Round not found</h1>
            <a href={href(projectId)} onClick={(e) => link(e, projectId)}>Back to rounds</a>
          </div>
        ) : (
          !viewError && (
            <p className="studio-empty" role="status">
              Loading round…
            </p>
          )
        )}
      </main>
    </div>
  );
}
