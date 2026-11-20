import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import IconArrowBackUp from "@tabler/icons-react/icons/IconArrowBackUp";
import IconArrowUpRight from "@tabler/icons-react/icons/IconArrowUpRight";
import IconCheck from "@tabler/icons-react/icons/IconCheck";
import IconChevronLeft from "@tabler/icons-react/icons/IconChevronLeft";
import IconChevronUp from "@tabler/icons-react/icons/IconChevronUp";
import IconCircle from "@tabler/icons-react/icons/IconCircle";
import IconDeviceDesktop from "@tabler/icons-react/icons/IconDeviceDesktop";
import IconDeviceIpadHorizontal from "@tabler/icons-react/icons/IconDeviceIpadHorizontal";
import IconDeviceMobile from "@tabler/icons-react/icons/IconDeviceMobile";
import IconDots from "@tabler/icons-react/icons/IconDots";
import IconExternalLink from "@tabler/icons-react/icons/IconExternalLink";
import IconEye from "@tabler/icons-react/icons/IconEye";
import IconEyeOff from "@tabler/icons-react/icons/IconEyeOff";
import IconLoader2 from "@tabler/icons-react/icons/IconLoader2";
import IconMessage2 from "@tabler/icons-react/icons/IconMessage2";
import IconMinus from "@tabler/icons-react/icons/IconMinus";
import IconPaperclip from "@tabler/icons-react/icons/IconPaperclip";
import IconPencil from "@tabler/icons-react/icons/IconPencil";
import IconPointer from "@tabler/icons-react/icons/IconPointer";
import IconRuler2 from "@tabler/icons-react/icons/IconRuler2";
import IconX from "@tabler/icons-react/icons/IconX";
import { Api, ApiError, submitStored } from "../shared/api";
import {
  annotationSchema,
  appliesAt,
  targetsOf,
  targetLabel,
  batchInputSchema,
  reviewPilotProject,
  reviewPilotSlug,
  batchLimit,
  validateBatch,
  protectedReceiptSchema,
  breakpointAt,
  breakpointSchema,
  validBreakpointRanges,
  defaultBreakpoints,
  priorityNames,
  type Annotation,
  type BatchInput,
  type ProtectedReceipt,
  type StorageConnection,
  type SubmissionSlot,
  type FeedbackFile,
  type Mark,
  type Point,
  type Project,
  type User,
} from "../shared/model";
import { MarkShape } from "../shared/Marks";
import {
  capturePageUrl,
  captureTarget,
  describe,
  gapFor,
  gapTarget,
  placeCapturedMark,
  pinPosition,
  placeMark,
  imageFile,
  selectorFor,
  resolve,
  short,
  snapshotImage,
  visible,
} from "./capture";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import css from "./widget.css?inline";
import { copyJson, DraftPersistence, emptyDrafts, pageUrl, type DraftStore, type Saved } from "./drafts";

import type { QAStudioProps } from "./index";

type WidgetConfig = {
  brand?: QAStudioProps["brand"];
  mode: "file" | "server";
  extensionStore?: DraftStore;
  server: string;
  submitUrl: string;
  authenticatedSubmitUrl: string;
  discoverProject: boolean;
  project: string;
  repo: string;
  breakpoints: Project["breakpoints"];
  branch: string;
  revision: string;
  appName: string;
  host: HTMLElement;
  shadow: ShadowRoot;
};

declare global {
  interface Window {
    QAStudio?: { pagePath: string; destroy(): void };
  }
}

const devices = [
  { id: "mobile", label: "Mobile", Icon: IconDeviceMobile },
  { id: "tablet", label: "Tablet", Icon: IconDeviceIpadHorizontal },
  { id: "desktop", label: "Desktop", Icon: IconDeviceDesktop },
] as const;

const toolbarShortcut = "Alt+Shift+Q";
const enabledControls = ":scope > :is(button:not(:disabled), a[href])";

type Tray = "drafts" | "rounds";
type Mode = "list" | "pick" | "edit" | "review" | "view" | "gap-pick" | "draw";
function moveControlFocus(
  event: ReactKeyboardEvent<HTMLElement>,
  previous: string,
  next: string,
) {
  const { key, currentTarget } = event;
  if (![previous, next, "Home", "End"].includes(key)) return;
  const controls = Array.from(currentTarget.querySelectorAll<HTMLElement>(enabledControls));
  const index = controls.findIndex((control) => control === event.target);
  if (index < 0) return;
  event.preventDefault();
  const to = key === "Home" ? 0 : key === "End" ? controls.length - 1 :
    (controls.length + index + (key === next ? 1 : -1)) % controls.length;
  controls[to]?.focus();
}

const clone = <T,>(value: T): T => structuredClone(value);
const round = (value: number) => Math.round(value * 10) / 10;
function place(item: Annotation) {
  const tag = item.capture.element.split(/[\s:#.]/, 1)[0];
  if (["main", "body", "html"].includes(tag)) return "Page";
  return short(item.capture.text || item.capture.element, 42);
}

function repoName(value: string) {
  return value
    .replace(/^git@github\.com:/, "")
    .replace(/^https?:\/\/github\.com\//, "")
    .replace(/\.git$/, "")
    .replace(/\/$/, "");
}
function parseBreakpoints(value: unknown) {
  if (!Array.isArray(value) || value.length !== 3)
    throw new Error("This preview needs three configured breakpoint ranges.");
  const ranges = value.map((range) => breakpointSchema.parse(range));
  if (!validBreakpointRanges(ranges))
    throw new Error("This preview's breakpoint ranges overlap or leave a gap.");
  return ranges;
}

function localProject(cfg: WidgetConfig): Project {
  return {
    id: cfg.project || "page-feedback",
    name: cfg.appName || "Page feedback",
    repo: "",
    branch: cfg.branch,
    baseSha: cfg.revision,
    previewUrl: capturePageUrl(),
    origins: [location.origin],
    breakpoints: parseBreakpoints(cfg.breakpoints),
  };
}
export function Widget({ cfg }: { cfg: WidgetConfig }) {
  const name = cfg.brand?.name?.trim() || "QA Studio";
  const logo = cfg.brand?.logo;
  const fileMode = cfg.mode === "file";
  const authenticatedSubmit = Boolean(cfg.authenticatedSubmitUrl);
  const relay = !fileMode && !authenticatedSubmit && !cfg.submitUrl;
  const signInFirst = relay || authenticatedSubmit;
  const sameOrigin = relay && !cfg.extensionStore && location.origin === cfg.server;
  const storage = useRef<(StorageConnection & { reserved: string[] }) | null>(null);
  const storagePort = useRef<MessagePort | null>(null);
  const wantsStorage = useRef(false);
  const [launch] = useState(() => {
    if (!relay || !window.opener) return null;
    const params = new URLSearchParams(location.hash.slice(1));
    const state = params.get("qaReview"), key = params.get("key");
    return state && key && [state, key].every(value => batchInputSchema.shape.id.safeParse(value).success)
      ? { state, key } : null;
  });
  const [checkingSession, setCheckingSession] = useState(signInFirst);
  const [studioEmail, setStudioEmail] = useState("");
  const savedConnection = useRef<{ project: Project; user: User; token: string } | null>(null);
  const relayActive = useRef(false);
  const imageFocus = useRef("");
  const sending = useRef(false);
  const [fileRounds, setFileRounds] = useState<FeedbackFile[]>([]);
  const [filePending, setFilePending] = useState<FeedbackFile | null>(null);
  const [panelHost, setPanelHost] = useState<HTMLElement | null>(null);
  const [tray, setTray] = useState<Tray | null>(null);
  const trayOpen = tray !== null;
  const [moreOpen, setMoreOpen] = useState(false);
  const syncMore = useCallback((menu: HTMLDivElement, shown: boolean) => {
    setMoreOpen(shown);
    if (!shown) return;
    requestAnimationFrame(() => {
      if (menu.matches(":popover-open:not(:focus-within)")) {
        menu.querySelector<HTMLElement>(enabledControls)?.focus();
      }
    });
  }, []);
  const watchMore = usePopoverRef(syncMore);
  const watchAttachments = usePopoverRef();
  const nativeAttachments = typeof cfg.host.showPopover === "function";
  const [railFocus, setRailFocus] = useState("qa-rail-comment");
  const panelWindow = useRef<Window | null>(null);
  const receiveRef = useRef<(event: MessageEvent) => void>(() => {});
  const panelRoot = useRef<ShadowRoot>(cfg.shadow);
  useEffect(
    () => () => {
      panelWindow.current?.close();
    },
    [],
  );
  function dockPanel() {
    panelWindow.current?.close();
    panelWindow.current = null;
    panelRoot.current = cfg.shadow;
    setPanelHost(null);
    setTray(null);
    setOpen(true);
    focusPanel("#qa-comment", "#qa-rail-more", ".panel .icon-button", ".pick-bar button", ".spacing-bar button");
  }
  function detachPanel() {
    if (panelWindow.current && !panelWindow.current.closed) {
      panelWindow.current.focus();
      return;
    }
    const win = window.open("", "", "popup,width=380,height=760");
    if (!win) {
      setError("Allow popups to open the review window");
      return;
    }
    panelWindow.current = win;
    win.document.title = name;
    win.addEventListener("message", (event) => receiveRef.current(event));
    win.document.documentElement.lang = "en";
    win.document.body.style.margin = "0";
    const host = win.document.createElement("div");
    host.style.cssText = cfg.host.style.cssText;
    const shadow = host.attachShadow({ mode: "open" });
    const style = win.document.createElement("style");
    style.textContent =
      css +
      `.panel, .panel.panel-edit, .panel.panel-view { position:static; width:100%; max-height:100dvh; height:100dvh; box-sizing:border-box; border:0; border-radius:0; box-shadow:none; } .panel .panel-body, .panel.panel-edit .panel-body, .panel.panel-view .panel-body { flex:1 1 auto; min-height:0; overflow:auto; } .panel .edit-actions { position:static; flex-shrink:0; }`;
    const base = win.document.createElement("base");
    base.href = location.href;
    win.document.head.append(base);
    const mount = win.document.createElement("div");
    shadow.append(style, mount);
    win.document.body.append(host);
    panelRoot.current = shadow;
    setPanelHost(mount);
    setOpen(true);
    win.addEventListener(
      "pagehide",
      () => {
        if (active.current) {
          panelWindow.current = null;
          panelRoot.current = cfg.shadow;
          setPanelHost(null);
          setOpen(true);
        }
      },
      { once: true },
    );
  }

  const [project, setProject] = useState<Project | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [data, setData] = useState<Saved>(emptyDrafts);
  const [mode, setMode] = useState<Mode>("list");
  const [open, setOpen] = useState(Boolean(cfg.extensionStore) || innerWidth > 480);
  const [edit, setEdit] = useState<Annotation | null>(null);
  const [review, setReview] = useState<BatchInput | null>(null);
  const [archiveJson, setArchiveJson] = useState("");
  const [archiveStatus, setArchiveStatus] = useState("");
  const [otherCount, setOtherCount] = useState(0);
  const [hover, setHover] = useState<Element | null>(null);
  const [pair, setPair] = useState<Element[]>([]);
  const rawHover = useRef<Element | null>(null);
  const [removed, setRemoved] = useState<Annotation | null>(null);
  const [pins, setPins] = useState(() => {
    try {
      return (cfg.extensionStore || localStorage).getItem("qa-studio:show-pins") !== "false";
    } catch {
      return true;
    }
  });
  const [attachId, setAttachId] = useState<string | null>(null);
  const [tool, setTool] = useState<Mark["kind"]>("arrow");
  const [stroke, setStroke] = useState<Mark | null>(null);
  const [view, setView] = useState({
    width: innerWidth,
    height: innerHeight,
    x: scrollX,
    y: scrollY,
    tick: 0,
  });
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [olderBuild, setOlderBuild] = useState(false);
  const roundSubmitted = /^Round (?:\d+ )?submitted/.test(status);
  useEffect(() => {
    if (!roundSubmitted) return;
    const timeout = window.setTimeout(() => setStatus(""), 6000);
    return () => window.clearTimeout(timeout);
  }, [roundSubmitted, status]);
  const shown = data.drafts;
  const api = useRef(new Api(cfg.authenticatedSubmitUrl || cfg.server));
  const [drafts] = useState(() => new DraftPersistence(fileMode, cfg.server, cfg.extensionStore));
  const repick = useRef(false);
  const store = useRef(data);
  const projectRef = useRef(project);
  const modeRef = useRef(mode);
  const editRef = useRef(edit);
  const active = useRef(true);
  const popup = useRef<Window | null>(null);
  const popupState = useRef("");
  const submitKey = useRef("");
  const pendingStroke = useRef<Mark | null>(null);
  const rawStroke = useRef<Mark | null>(null);
  const moveFrame = useRef(0);
  const tokenKey = (projectId: string) =>
    `qa-studio:token:${cfg.server}:${projectId}${authenticatedSubmit ? `:${cfg.authenticatedSubmitUrl}` : ""}`;
  const cacheKey = `qa-studio:project:${cfg.server}:${cfg.project}`;
  const projectStore = () => cfg.extensionStore ?? localStorage;
  const relayKey = `qa-studio:relay:${cfg.server}:${cfg.project}`;
  const consentKey = `${relayKey}:user`;
  const relayStore = () => cfg.extensionStore ?? sessionStorage;
  const storageKey = `${relayKey}:storage:${location.origin}`;
  store.current = data;
  projectRef.current = project;
  modeRef.current = mode;
  editRef.current = edit;
  function noteError(e: unknown) {
    setError(
      e instanceof Error
        ? e.message
        : "The request could not finish. Your drafts are kept.",
    );
  }
  function updateDrafts(saved: Saved) {
    store.current = saved;
    setData(saved);
  }
  function save(next: Saved) {
    try {
      drafts.save(next, projectRef.current, updateDrafts);
      return true;
    } catch (e) {
      noteError(e);
      return false;
    }
  }
  const focusPanel = useCallback((...selectors: string[]) => {
    requestAnimationFrame(() => {
      for (const selector of selectors) {
        const target = panelRoot.current.querySelector<HTMLElement>(selector);
        if (target?.getClientRects().length && !target.closest("[inert]")) {
          target.focus();
          return;
        }
      }
    });
  }, []);
  function focusList(previous: Mode, item: Annotation | null) {
    const draft = item && `[data-draft-id="${item.id}"] .item-actions button`;
    focusPanel(
      ...(draft ? [draft] : []),
      ...(previous === "review" ? ["#qa-rail-submit:not(:disabled)"] : []),
      ".qa-rail button[tabindex='0']",
      ".panel-list .tool-row button",
      ".launcher",
    );
  }
  function leaveEditor() {
    focusList(modeRef.current, editRef.current);
    setError("");
    setEdit(null);
    setMode("list");
  }
  const togglePanel = useCallback((next: boolean) => {
    setOpen(next);
    setTray(null);
    if (!next) setMoreOpen(false);
    focusPanel(next
      ? modeRef.current === "list" ? ".qa-rail button[tabindex='0']" : ".panel .icon-button"
      : ".launcher");
  }, [focusPanel]);

  useEffect(() => {
    if (mode !== "list" || busy || panelHost) return;
    const toggleOnShortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented || event.isComposing || event.repeat ||
        !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey ||
        (event.code !== "KeyQ" && event.key.toLowerCase() !== "q")
      ) return;

      const editing = event.composedPath().some((node) =>
        node instanceof Element &&
        (node.matches("input, textarea, select, [role='textbox']") ||
          (node instanceof HTMLElement && node.isContentEditable))
      );
      if (editing) return;
      event.preventDefault();
      togglePanel(!open);
    };
    document.addEventListener("keydown", toggleOnShortcut);
    return () => document.removeEventListener("keydown", toggleOnShortcut);
  }, [busy, mode, open, panelHost, togglePanel]);

  function togglePins() {
    const next = !pins;
    setPins(next);
    try {
      (cfg.extensionStore || localStorage).setItem("qa-studio:show-pins", String(next));
    } catch {
      /* Keep the choice in this tab. */
    }
  }
  function closeMore() {
    panelRoot.current.getElementById("qa-more-tools")?.hidePopover();
    setMoreOpen(false);
    focusPanel('#qa-rail-more[aria-expanded="false"]');
  }
  useEffect(() => {
    if (!tray || !open || panelHost || mode !== "list") return;
    function outside(event: PointerEvent) {
      if (!event.composedPath().includes(cfg.host)) setTray(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setTray(null);
      if (tray === "rounds") focusPanel("#qa-rail-more");
      else focusPanel("#qa-rail-drafts", "#qa-rail-more");
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [cfg.host, mode, open, panelHost, tray]);
  function focusComment() {
    requestAnimationFrame(() => {
      panelRoot.current.getElementById("qa-comment")?.focus();
    });
  }
  function checkProject(next: Project) {
    if (
      !next || typeof next.id !== "string" || !next.id || (!cfg.discoverProject && next.id !== cfg.project) ||
      ![next.name, next.repo, next.branch, next.baseSha, next.previewUrl].every(value => typeof value === "string") ||
      !Array.isArray(next.origins) || !next.origins.includes(location.origin) ||
      !Array.isArray(next.breakpoints)
    ) throw new Error("This connection does not match the preview.");
    parseBreakpoints(next.breakpoints);
    return next;
  }
  function openConnectedDrafts(next: Project) {
    setProject(next);
    projectRef.current = next;
    try {
      const saved = drafts.loadConnected(next);
      updateDrafts(saved);
      setReady(true);
      setOtherCount(collectDrafts(next).length - saved.drafts.length);
      setOlderBuild(drafts.hasOlderConnectedDrafts(next));
    } catch (e) {
      noteError(e);
      setReady(false);
    }
  }
  function checkUser(me: User, next: Project) {
    if (!me || me.role !== "author" || typeof me.id !== "string" || !me.id ||
        typeof me.name !== "string" || !me.name ||
        typeof me.email !== "string" || !me.email ||
        me.scope?.projectId !== next.id || me.scope.origin !== location.origin)
      throw new Error("This connection does not match the preview.");
    return me;
  }
  function checkStorage(grant: StorageConnection) {
    const project = checkProject(grant.project);
    checkUser(grant.user, project);
    const validUrl = (value: string, put: boolean) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      if (url.username || url.password || url.hash) return false;
      const loopback = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host);
      if (loopback(new URL(cfg.server).hostname) && loopback(url.hostname))
        return ["https:", "http:"].includes(url.protocol);
      return put
        ? url.origin === "https://vercel.com" && url.pathname.startsWith("/api/blob/")
        : url.protocol === "https:" && !url.port && /^[a-z0-9-]+\.private\.blob\.vercel-storage\.com$/.test(url.hostname);
    };
    if (!Array.isArray(grant.slots) || !grant.slots.length || grant.slots.length > 3 ||
        new Set(grant.slots.map(s => s.id)).size !== grant.slots.length ||
        !grant.slots.every(s => batchInputSchema.shape.id.safeParse(s.id).success &&
          Number.isFinite(s.expiresAt) && s.expiresAt > Date.now() && validUrl(s.putUrl, true) && validUrl(s.getUrl, false)))
      throw new Error("This connection has no valid submission slots. Reconnect from the widget.");
  }
  function rememberStorage(grant: typeof storage.current) {
    try {
      relayStore().setItem(storageKey, grant ? JSON.stringify(grant) : "");
    } catch {
      throw new Error("Browser storage is full or unavailable. Free some space and connect again. Your drafts are kept.");
    }
    storage.current = grant;
  }
  function submissionSlot(id?: string) {
    const grant = storage.current;
    const slot = grant?.slots.find(s => s.expiresAt > Date.now() && (id ? s.id === id : !grant.reserved.includes(s.id)));
    if (!slot) throw new ApiError("Reconnect to submit this round. Your drafts are kept.", 401);
    return slot;
  }
  function retireSlot(id: string) {
    const grant = storage.current;
    if (!grant) return;
    const slots = grant.slots.filter(s => s.id !== id);
    try { rememberStorage(slots.length ? { ...grant, slots, reserved: grant.reserved.filter(key => key !== id) } : null); }
    catch { storage.current = null; }
    if (!storage.current || !slots.some(s => !grant.reserved.includes(s.id) && s.expiresAt > Date.now())) setUser(null);
  }
  async function confirmedUser(token: string, next: Project) {
    const me = await new Api(cfg.authenticatedSubmitUrl, token).submissionUser();
    return checkUser(me, next);
  }
  function acceptConnection(next: Project, me: User) {
    projectStore().setItem(cacheKey, JSON.stringify(next));
    setError("");
    openConnectedDrafts(next);
    setUser(me);
    setOffline(false);
    setStatus("");
    focusPanel("#qa-rail-comment", ".panel-list .tool-row button");
  }
  async function loadStudioSession(approve = false) {
    const { token } = await new Api(cfg.server).request<{ token: string | null }>("/auth/google/session", {});
    if (!token) {
      savedConnection.current = null;
      setStudioEmail("");
      if (approve) {
        clearConnection(cfg.project);
        throw new Error("Your Studio session ended. Connect again to sign in.");
      }
      return;
    }
    const grant = await new Api(cfg.server, token).connect(cfg.project, location.origin);
    const scoped = new Api(cfg.server, grant.token);
    const [config, me] = await Promise.all([scoped.config(), scoped.me()]);
    const project = config.projects.find(p => p.id === cfg.project);
    if (project && active.current && !popup.current) {
      const previous = savedConnection.current?.user;
      savedConnection.current = { project: checkProject(project), user: checkUser(me, project), token: grant.token };
      setStudioEmail(me.email);
      if (approve && previous && (previous.id !== me.id || previous.email !== me.email)) {
        clearConnection(cfg.project);
        throw new Error(`Studio is now signed in as ${me.email}. Connect again to use this account.`);
      }
      if (approve || sessionStorage.getItem(consentKey) === me.id) connectStudioSession();
    }
  }
  function connectStudioSession() {
    const session = savedConnection.current;
    if (!session) return;
    api.current.token = session.token;
    sessionStorage.setItem(consentKey, session.user.id);
    popupState.current = "";
    submitKey.current = "";
    relayStore().setItem(relayKey, "");
    acceptConnection(session.project, session.user);
  }
  function disconnectRelay() {
    popup.current = null;
    popupState.current = "";
    submitKey.current = "";
    relayActive.current = false;
    try { relayStore().setItem(relayKey, ""); } catch { /* The current page still disconnects. */ }
    setUser(null);
  }
  function clearConnection(projectId: string) {
    api.current.token = "";
    setUser(null);
    try { sessionStorage.removeItem(tokenKey(projectId)); } catch { /* Reconnect in this tab. */ }
  }
  async function load() {
    setError("");
    if (fileMode) {
      try {
        const next = localProject(cfg);
        setProject(next);
        projectRef.current = next;
        const loaded = drafts.loadFile(next);
        if (!loaded) {
          setReady(true);
          setStatus(
            "Browser storage is unavailable. Comments stay in this tab. Export before leaving; comments from other tabs cannot be read.",
          );
          return;
        }
        setFileRounds(loaded.rounds);
        updateDrafts(loaded.saved);
        setReady(true);
        setOlderBuild(loaded.olderBuild);
        setOtherCount(collectDrafts(next).length - loaded.saved.drafts.length);
      } catch (e) {
        noteError(e);
        setReady(false);
      }
      return;
    }
    let next: Project | undefined;
    try {
      next = localProject(cfg);
      const raw = projectStore().getItem(cacheKey);
      if (raw) {
        try {
          next = checkProject(JSON.parse(raw));
        } catch {
          next = localProject(cfg);
        }
      }
      if (!next.origins.includes(location.origin))
        throw new Error("This preview origin is not enabled for this project.");
      if (!signInFirst) projectStore().setItem(cacheKey, JSON.stringify(next));
      setOffline(false);
    } catch (e) {
      try {
        const cached = JSON.parse(
          (cfg.extensionStore ?? localStorage).getItem(cacheKey) || "null",
        ) as Project | null;
        if (cached?.origins.includes(location.origin)) {
          next = cached;
          setOffline(true);
          setStatus(
            "Using saved project settings. Drafts work offline; reconnect before submitting.",
          );
        } else throw e;
      } catch {
        noteError(e);
        return;
      }
    }
    if (!active.current || !next) return;
    openConnectedDrafts(next);
    if (authenticatedSubmit) {
      const state = popupState.current;
      try {
        const token = sessionStorage.getItem(tokenKey(next.id));
        if (!token) return;
        const me = await confirmedUser(token, next);
        if (active.current && state === popupState.current) {
          api.current.token = token;
          setUser(me);
        }
      } catch (e) {
        if (active.current && state === popupState.current) {
          clearConnection(next.id);
          noteError(e);
        }
      }
      return;
    }
    if (relay) {
      if (launch) return;
      if (!sameOrigin) {
        try {
          const raw = relayStore().getItem(storageKey);
          if (raw && (!store.current.pending || store.current.pendingStorage)) {
            const saved = JSON.parse(raw);
            checkStorage(saved);
            if (!Array.isArray(saved.reserved) || !saved.reserved.every((id: string) => saved.slots.some((s: SubmissionSlot) => s.id === id)))
              throw new Error("This connection needs to be renewed.");
            storage.current = saved;
            submissionSlot(store.current.pending?.id);
            acceptConnection(saved.project, saved.user);
            return;
          }
        } catch { storage.current = null; /* A missing or expired grant needs a fresh connection. */ }
      }
      try {
        const legacyPending = store.current.pending && !store.current.pendingStorage;
        const stored = (sameOrigin || legacyPending) && relayStore().getItem(relayKey);
        if (stored) {
          const [state, key] = stored.split(":");
          if (state && key) {
            popupState.current = state;
            submitKey.current = key;
          }
        }
      } catch { /* Connect in this page. */ }
      if (sameOrigin) {
        try { await loadStudioSession(); } catch { /* The Connect button opens Studio for sign-in. */ }
      }
    }
  }
  useEffect(() => {
    const grant = storage.current;
    if (!user || !grant) return;
    const pending = data.pending?.id;
    const slots = grant.slots.filter(s => pending ? s.id === pending : !grant.reserved.includes(s.id));
    const expiry = Math.max(0, ...slots.map(s => s.expiresAt));
    const timer = window.setTimeout(() => {
      if (storage.current === grant && !sending.current) setUser(null);
    }, Math.max(0, expiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [user, data.pending, data.submitted]);
  useEffect(() => {
    if (!fileMode || cfg.extensionStore) return;
    const sync = (event: StorageEvent) => {
      const current = projectRef.current;
      if (!current || !event.key || ["edit", "draw", "pick"].includes(modeRef.current)) return;
      try {
        const loaded = drafts.syncFile(current, event.key, store.current);
        if (!loaded) return;
        setFileRounds(loaded.rounds);
        updateDrafts(loaded.saved);
        setOtherCount(collectDrafts(current).length - loaded.saved.drafts.length);
        setReview(null);
        setMode("list");
        setStatus(
          "Saved comments changed in another tab. Review the export again before sending it.",
        );
      } catch (e) {
        noteError(e);
        setReady(false);
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [cfg.extensionStore, fileMode]);
  useEffect(() => {
    active.current = true;
    void load().finally(() => {
      if (active.current && !launch) setCheckingSession(false);
    });
    const resize = new ResizeObserver(schedule);
    resize.observe(document.documentElement);
    const mutation = new MutationObserver(schedule);
    mutation.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "src"],
    });
    function schedule() {
      if (!moveFrame.current)
        moveFrame.current = requestAnimationFrame(() => {
          moveFrame.current = 0;
          if (active.current)
            setView((v) => ({
              width: innerWidth,
              height: innerHeight,
              x: scrollX,
              y: scrollY,
              tick: v.tick + 1,
            }));
        });
    }
    window.addEventListener("scroll", schedule, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", schedule);
    let launchPending = Boolean(launch);
    const launchTimeout = launch ? window.setTimeout(() => {
      launchPending = false;
      if (popupState.current === launch.state) {
        storagePort.current?.close();
        storagePort.current = null;
        clearLaunchReferences();
      }
      finishLaunch();
    }, 60000) : undefined;
    function clearLaunchReferences() {
      popup.current = null;
      popupState.current = "";
      submitKey.current = "";
      wantsStorage.current = false;
    }
    function finishLaunch() {
      window.clearTimeout(launchTimeout);
      setCheckingSession(false);
    }
    const onMessage = async (e: MessageEvent) => {
      if (launchPending && e.isTrusted && e.origin === cfg.server && e.source === window.opener &&
          e.data?.type === "qa-studio-storage-ready" && e.data.state === launch?.state && launch) {
        launchPending = false;
        if (store.current.pending && !store.current.pendingStorage) {
          finishLaunch();
          setError("Finish the pending submission before starting a new review.");
          return;
        }
        popup.current = window.opener;
        popupState.current = launch.state;
        submitKey.current = launch.key;
        wantsStorage.current = true;
        history.replaceState(history.state, "", location.pathname + location.search);
      }
      if (fileMode || !e.isTrusted || e.origin !== cfg.server || !popupState.current ||
          !e.data || e.data.state !== popupState.current || !e.source) return;
      if (wantsStorage.current && e.source === popup.current && e.data.type === "qa-studio-storage-ready") {
        if (storagePort.current) return;
        const { port1, port2 } = new MessageChannel();
        const state = popupState.current;
        storagePort.current = port1;
        const pending = store.current.pendingStorage ? store.current.pending : null;
        port1.onmessage = ({ data }) => {
          if (!active.current || popupState.current !== state || storagePort.current !== port1) return;
          if (data?.type === "qa-studio-storage-connected") {
            try {
              const grant: StorageConnection = data.grant;
              checkStorage(grant);
              if (pending && (pending.projectId !== grant.project.id || !grant.slots.some(s => s.id === pending.id)))
                throw new Error("This connection does not include the pending round. Your drafts are kept.");
              rememberStorage({ ...grant, reserved: pending ? [pending.id] : [] });
              acceptConnection(grant.project, grant.user);
              port1.postMessage({ type: "qa-studio-storage-accepted" });
              if (launch?.state === state && window.opener === popup.current) window.opener = null;
              popup.current = null;
              popupState.current = "";
              submitKey.current = "";
              wantsStorage.current = false;
            } catch (error) {
              port1.postMessage({ type: "qa-studio-storage-error" });
              noteError(error);
            }
          } else if (data?.type === "qa-studio-storage-error" && typeof data.error === "string") {
            setError(data.error);
          }
          if (launch?.state === state && popup.current === window.opener) clearLaunchReferences();
          if (launch?.state === state) finishLaunch();
          port1.close();
          storagePort.current = null;
        };
        popup.current!.postMessage({ type: "qa-studio-storage-channel", state, key: submitKey.current,
          resume: pending?.id }, cfg.server, [port2]);
        return;
      }
      if (relay && !storage.current && !wantsStorage.current && e.data.type === "qa-studio-relay-ready" && !relayActive.current) {
        if (popup.current && e.source !== popup.current) return;
        popup.current = e.source as Window;
        popup.current.postMessage({ type: "qa-studio-relay-hello", state: popupState.current }, cfg.server);
        return;
      }
      if (e.source !== popup.current) return;
      if (relay && !wantsStorage.current && e.data.type === "qa-studio-relay-connected") {
        if (relayActive.current) return;
        try {
          const next = checkProject(e.data.project);
          acceptConnection(next, checkUser(e.data.user, next));
          api.current.token = "";
          relayActive.current = true;
        } catch (error) { noteError(error); }
        return;
      }
      if (signInFirst && e.data.type === "qa-studio-connect-error") {
        if (typeof e.data.error === "string") setError(e.data.error);
        return;
      }
      if (e.data.type !== "qa-studio-connected" || typeof e.data.token !== "string") return;
      if (sameOrigin) {
        const { token, state } = e.data;
        popup.current = null;
        setCheckingSession(true);
        try {
          const project = checkProject(e.data.project);
          const me = checkUser(await new Api(cfg.server, token).me(), project);
          if (!active.current || popupState.current !== state) return;
          savedConnection.current = { project, user: me, token };
          connectStudioSession();
        } catch (error) { noteError(error); }
        finally { if (active.current) setCheckingSession(false); }
        return;
      }
      if (authenticatedSubmit) {
        const { state, token } = e.data;
        setBusy(true);
        try {
          if (e.data.authenticatedSubmitUrl !== cfg.authenticatedSubmitUrl)
            throw new Error("This submission receiver does not match QA Studio.");
          const next = checkProject(e.data.project);
          const me = await confirmedUser(token, next);
          if (!active.current || state !== popupState.current) return;
          if (e.data.user?.id !== me.id || e.data.user.email !== me.email)
            throw new Error("This connection does not match the signed-in reviewer.");
          projectStore().setItem(cacheKey, JSON.stringify(next));
          sessionStorage.setItem(tokenKey(next.id), token);
          openConnectedDrafts(next);
          api.current.token = token;
          setUser(me);
          setOffline(false);
          setStatus("");
          popup.current?.close();
          popup.current = null;
          focusPanel("#qa-rail-comment", ".panel-list .tool-row button");
        } catch (error) {
          if (active.current && state === popupState.current) noteError(error);
        } finally {
          if (active.current && state === popupState.current) setBusy(false);
        }
        return;
      }

    };
    const watchRelay = relay ? window.setInterval(() => {
      if (launchPending && (!window.opener || window.opener.closed)) {
        launchPending = false;
        finishLaunch();
      }
      if (sameOrigin && !relayActive.current) return;
      if (!popup.current?.closed) return;
      if (popupState.current === launch?.state) finishLaunch();
      disconnectRelay();
      setError("The Studio window closed. Reconnect to continue. Your drafts are kept.");
    }, 500) : undefined;
    receiveRef.current = onMessage;
    window.addEventListener("message", onMessage);
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Shift") previewStroke(true);
      if (e.key === "Alt" && modeRef.current === "gap-pick" && rawHover.current) setHover(rawHover.current);
      if (e.key === "Escape" && modeRef.current !== "list") {
        const attachments = panelRoot.current.getElementById("qa-attachments");
        const nativeOpen = attachments?.hasAttribute("popover") && attachments.matches(":popover-open");
        const fallbackOpen = attachments && !attachments.hasAttribute("popover") && !attachments.hidden;
        e.preventDefault();
        if (nativeOpen || fallbackOpen) {
          if (nativeOpen) attachments?.hidePopover();
          else setAttachId(null);
          focusPanel('[aria-controls="qa-attachments"]');
          return;
        }
        if (["draw", "pick", "gap-pick"].includes(modeRef.current)) {
          endPick();
        } else {
          leaveEditor();
          setPair([]);
          setHover(null);
        }
      }
      if (
        e.key === "Enter" &&
        (modeRef.current === "pick" || modeRef.current === "gap-pick") &&
        !e.composedPath().includes(cfg.host)
      ) {
        const node = document.activeElement;
        if (node && node !== document.body) {
          e.preventDefault();
          e.stopImmediatePropagation();
          choose(node);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") previewStroke(false);
      if (e.key === "Alt" && modeRef.current === "gap-pick" && rawHover.current) setHover(gapTarget(rawHover.current));
    };
    const onMove = (e: PointerEvent) => {
      if (!["pick", "gap-pick"].includes(modeRef.current)) return;
      const node = e.composedPath().includes(cfg.host) ? null : e.target as Element;
      rawHover.current = node;
      setHover(node && modeRef.current === "gap-pick" ? gapTarget(node,e.altKey) : node);
    };
    const onClick = (e: MouseEvent) => {
      if (
        !["pick", "gap-pick"].includes(modeRef.current) ||
        e.composedPath().includes(cfg.host)
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const node = e.target as Element;
      choose(modeRef.current === "gap-pick" ? gapTarget(node,e.altKey) : node, {
        x: e.clientX + scrollX,
        y: e.clientY + scrollY,
      });
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("click", onClick, true);
    return () => {
      active.current = false;
      resize.disconnect();
      mutation.disconnect();
      cancelAnimationFrame(moveFrame.current);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("message", onMessage);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("click", onClick, true);
      window.clearTimeout(launchTimeout);
      clearInterval(watchRelay);
      storagePort.current?.close();
      if ((!relay || wantsStorage.current) && popup.current !== window.opener) popup.current?.close();
    };
  }, []);
  useEffect(() => {
    let frame = 0;
    const refresh = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          setView((v) => ({ ...v, tick: v.tick + 1 }));
        });
    };
    const observer = new ResizeObserver(refresh);
    const nodes = new Set<Element>();
    for (const item of [...data.drafts, ...(edit ? [edit] : [])]) {
      const node = resolve(item.capture.selector);
      if (node) nodes.add(node);
    }
    pair.forEach((node) => nodes.add(node));
    for (const item of [...data.drafts, ...(edit ? [edit] : [])])
      for (const mark of item.marks)
        for (const anchor of mark.anchors || []) {
          const node = resolve(anchor.selector);
          if (node) nodes.add(node);
        }
    nodes.forEach((node) => observer.observe(node));
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [data.drafts, edit, pair]);
  function choose(node: Element, point?: Point, gapComment = false) {
    const current = projectRef.current;
    if (
      !current ||
      !(node instanceof Element) ||
      node === cfg.host ||
      node === document.documentElement ||
      node === document.body ||
      !visible(node)
    )
      return;
    setHover(null);
    if (modeRef.current === "gap-pick" && !gapComment) {
      setPair((old) =>
        old.length !== 1 ? [node] : old[0] === node ? old : [old[0], node],
      );
      return;
    }
    const previous = editRef.current;
    if (
      repick.current &&
      previous &&
      resolve(previous.capture.selector) === node
    ) {
      repick.current = false;
      setMode("edit");
      focusComment();
      return;
    }
    repick.current = false;
    const capture = captureTarget(node, current, point);
    const actualRevision = /^[a-f0-9]{40}$/i.test(cfg.revision)
      ? cfg.revision.toLowerCase()
      : undefined;
    if (actualRevision) capture.revision = actualRevision;
    else if (
      !current.baseSha || fileMode ||
      !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
    )
      capture.revision = undefined;
    setEdit({
      id: previous?.id || crypto.randomUUID(),
      comment: previous?.comment || "",
      priority: previous?.priority || "medium",
      repeatAsk: previous?.repeatAsk,
      capture,
      targets: previous?.targets ?? (cfg.discoverProject
        ? undefined
        : { breakpoints: [capture.breakpoint.id] }),
      video: previous?.video,
      marks:
        gapComment && pair.length === 2
          ? gapFor(pair[0], pair[1]).gaps.map((gap) => ({
              id: crypto.randomUUID(),
              kind: "measure" as const,
              color: "amber" as const,
              points: gap.points.map((p) => ({
                x: p.x + scrollX,
                y: p.y + scrollY,
              })),
              frame: {
                width: innerWidth,
                height: innerHeight,
                scrollX,
                scrollY,
              },
              anchors: [...pair]
                .sort((a, b) =>
                  gap.axis === "x"
                    ? a.getBoundingClientRect().left -
                      b.getBoundingClientRect().left
                    : a.getBoundingClientRect().top -
                      b.getBoundingClientRect().top,
                )
                .map(nodeAnchor),
              label: `${round(gap.value)}px ${
                gap.axis === "x" ? "horizontal" : "vertical"
              } gap`,
            }))
          : [],
      screenshot: null,
      screenshotNote: "No image attached. CSS and geometry are captured.",
      createdAt: previous?.createdAt || new Date().toISOString(),
    });
    setPair([]);
    setOpen(true);
    setMode("edit");
    focusComment();
  }
  function connect() {
    if (!signInFirst || busy || checkingSession) return;
    setError("");
    if (relay && popup.current && !popup.current.closed) {
      popup.current.focus();
      return;
    }
    if (relay && !sameOrigin && !cfg.extensionStore && cfg.project === reviewPilotProject && !store.current.pending) {
      const review = new URL("/review", cfg.server);
      review.searchParams.set("project", reviewPilotSlug);
      location.assign(review.href);
      return;
    }
    if (sameOrigin && savedConnection.current) {
      setCheckingSession(true);
      void loadStudioSession(true).catch(noteError).finally(() => { if (active.current) setCheckingSession(false); });
      return;
    }
    popupState.current = crypto.randomUUID();
    relayActive.current = false;
    wantsStorage.current = relay && !sameOrigin && (!store.current.pending || Boolean(store.current.pendingStorage));
    storagePort.current?.close();
    storagePort.current = null;
    setUser(null);
    const url = new URL("/connect", cfg.server);
    url.searchParams.set(wantsStorage.current ? "storage" : sameOrigin ? "direct" : relay ? "relay" : "inline", "1");
    if (cfg.discoverProject) url.searchParams.set("preview", capturePageUrl());
    else url.searchParams.set("project", cfg.project);
    url.searchParams.set("origin", location.origin);
    url.searchParams.set("state", popupState.current);
    if (relay) {
      submitKey.current = crypto.randomUUID();
      url.hash = new URLSearchParams({ key: submitKey.current }).toString();
      if (!wantsStorage.current) {
        try { relayStore().setItem(relayKey, `${popupState.current}:${submitKey.current}`); } catch { /* Connect in this page. */ }
      }
    }
    popup.current = (relay ? window : panelWindow.current || window).open(
      url.href,
      relay ? `qa-studio-connect-${popupState.current}` : "qa-studio-connect",
      "popup,width=560,height=700",
    );
    if (!popup.current)
      setError(
        "Your browser blocked the sign-in window. Allow this popup, then connect again.",
      );
  }
  function beginPick(kind: "pick" | "gap-pick") {
    if (signInFirst && !user) return;
    setTray(null);
    setStatus("");
    repick.current = false;
    setError("");
    setEdit(null);
    setPair([]);
    setMode(kind);
    setOpen(true);
    setHover(null);
  }
  function endPick() {
    const back =
      modeRef.current === "draw" ||
      (repick.current && Boolean(editRef.current));
    pendingStroke.current = null;
    rawStroke.current = null;
    repick.current = false;
    setStroke(null);
    setHover(null);
    const gap = modeRef.current === "gap-pick";
    if (gap) setPair([]);
    setMode(back ? "edit" : "list");
    if (back) focusComment();
    else focusPanel(
      gap ? "#qa-rail-gap" : "#qa-rail-comment",
      ".panel-list .tool-row button",
      ".launcher",
    );
  }
  function reselect() {
    const node = edit && resolve(edit.capture.selector);
    if (node)
      node.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
    repick.current = true;
    setHover(node || null);
    setMode("pick");
  }
  function openDraft(item: Annotation) {
    setAttachId(null);
    setStatus("");
    setEdit(clone(item));
    setMode(
      needsConnection || (!fileMode && data.pending?.annotations.some((a) => a.id === item.id))
        ? "view"
        : "edit",
    );
    setError("");
    setOpen(true);
    focusComment();
  }
  function saveDraft() {
    if (!edit || !edit.comment.trim()) {
      setError("Write a comment before saving.");
      focusComment();
      return;
    }
    const parsed = annotationSchema.safeParse({
      ...edit,
      comment: edit.comment.trim(),
    });
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.message || "Check this comment before saving.",
      );
      return;
    }
    if (
      project &&
      !project.breakpoints.some((bp) => {
        const t = targetsOf(parsed.data);
        return (
          t.breakpoints.includes(bp.id) &&
          (t.max === undefined || t.max >= bp.min) &&
          (t.min === undefined || bp.max === null || t.min < bp.max)
        );
      })
    ) {
      setError("Choose a breakpoint that includes this width range.");
      return;
    }
    const found = data.drafts.some((a) => a.id === edit.id);
    const persisted = save({
      ...data,
      drafts: found
        ? data.drafts.map((a) => (a.id === edit.id ? parsed.data : a))
        : [...data.drafts, parsed.data],
    });
    if (!persisted && fileMode) return;
    leaveEditor();
    setStatus(
      persisted
        ? "Saved locally"
        : "Draft kept in this tab. Browser storage is unavailable.",
    );
  }
  function removeDraft() {
    if (!edit) return;
    const old = data.drafts.find((item) => item.id === edit.id);
    if (!old) return;
    if (
      !save({
        ...data,
        drafts: data.drafts.filter((item) => item.id !== old.id),
      })
    ) {
      // A failed storage write must not leave the comment removed in memory.
      if (!store.current.drafts.some((item) => item.id === old.id)) {
        const restored = {
          ...store.current,
          drafts: [...store.current.drafts, old],
        };
        store.current = restored;
        setData(restored);
      }
      return;
    }
    setRemoved(old);
    setEdit(null);
    setMode("list");
    setTray(store.current.drafts.length + otherCount > 0 ? "drafts" : null);
    setStatus("");
    setError("");
    focusPanel("#qa-undo-remove");
  }
  function undoRemove() {
    if (!removed || !save({
      ...data,
      drafts: [...data.drafts.filter((item) => item.id !== removed.id), removed],
    })) return;
    focusList("list", removed);
    setRemoved(null);
    setError("");
    setStatus("Draft restored");
  }
  function nodeAnchor(node: Element) {
    const box = node.getBoundingClientRect();
    return {
      selector: selectorFor(node),
      rect: {
        x: box.x + scrollX,
        y: box.y + scrollY,
        width: box.width,
        height: box.height,
      },
    };
  }
  function anchorFor(point: Point, fallback?: Element) {
    const node =
      document
        .elementsFromPoint(point.x - scrollX, point.y - scrollY)
        .find(
          (at) =>
            at !== cfg.host &&
            at !== document.body &&
            at !== document.documentElement &&
            !cfg.host.contains(at),
        ) || fallback;
    if (!node)
      return {
        selector: "body",
        rect: {
          x: 0,
          y: 0,
          width: innerWidth,
          height: document.body.scrollHeight,
        },
      };
    return nodeAnchor(node);
  }
  function startDrawing(kind: Mark["kind"]) {
    if (!edit) return;
    setTool(kind);
    setMode("draw");
    setStroke(null);
    pendingStroke.current = null;
    rawStroke.current = null;
    setError("");
  }
  function finishMark(mark: Mark) {
    if (!edit) return;
    const a = mark.points[0],
      b = mark.points[mark.points.length - 1];
    if (mark.kind === "measure")
      mark.label = `${round(Math.hypot(b.x - a.x, b.y - a.y))}px · Δx ${round(
        Math.abs(b.x - a.x),
      )} · Δy ${round(Math.abs(b.y - a.y))}`;
    if (
      (mark.points.length > 1 && Math.hypot(b.x - a.x, b.y - a.y) >= 1) ||
      (mark.kind === "draw" && mark.points.length > 2)
    ) {
      const node = resolve(edit.capture.selector);
      mark.anchors =
        mark.kind === "draw" || mark.kind === "circle"
          ? [
              anchorFor(
                { x: edit.capture.rect.x + 1, y: edit.capture.rect.y + 1 },
                node || undefined,
              ),
            ]
          : [anchorFor(a, node || undefined), anchorFor(b, node || undefined)];
      if ((mark.kind === "draw" || mark.kind === "circle") && node) {
        mark.anchors = [nodeAnchor(node)];
      }
      setEdit((old) => (old ? { ...old, marks: [...old.marks, mark] } : old));
      setStatus(
        mark.kind === "measure" ? `Measured ${mark.label}.` : "Markup added",
      );
    }
    pendingStroke.current = null;
    rawStroke.current = null;
    setStroke(null);
    setMode("edit");
    focusComment();
  }
  function straight(mark: Mark, shift: boolean): Mark {
    if (!shift || mark.kind === "measure") return mark;
    if (mark.kind === "circle") {
      const a = mark.points[0],
        b = mark.points[mark.points.length - 1],
        size = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      return {
        ...mark,
        points: [
          a,
          {
            x: a.x + Math.sign(b.x - a.x || 1) * size,
            y: a.y + Math.sign(b.y - a.y || 1) * size,
          },
        ],
      };
    }
    const a = mark.points[0],
      b = mark.points[mark.points.length - 1];
    const step = Math.PI / 4;
    const angle = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / step) * step;
    const x = Math.round(Math.cos(angle)),
      y = Math.round(Math.sin(angle));
    const length = Math.hypot(b.x - a.x, b.y - a.y) / (x && y ? Math.SQRT2 : 1);
    return {
      ...mark,
      points: [a, { x: a.x + x * length, y: a.y + y * length }],
    };
  }
  function previewStroke(shift: boolean) {
    const raw = rawStroke.current;
    if (!raw || modeRef.current !== "draw") return;
    const next = straight(raw, shift);
    pendingStroke.current = next;
    setStroke(next);
  }
  function pointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || mode !== "draw" || !edit) return;
    const p = { x: e.clientX + scrollX, y: e.clientY + scrollY };
    if (tool === "measure") {
      if (pendingStroke.current) {
        finishMark({
          ...pendingStroke.current,
          points: [pendingStroke.current.points[0], p],
        });
      } else {
        const next: Mark = {
          id: crypto.randomUUID(),
          kind: tool,
          points: [p, p],
          frame: { width: innerWidth, height: innerHeight, scrollX, scrollY },
          color:
            edit.priority === "high"
              ? "red"
              : edit.priority === "medium"
                ? "amber"
                : "blue",
        };
        pendingStroke.current = next;
        setStroke(next);
      }
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const next: Mark = {
      id: crypto.randomUUID(),
      kind: tool,
      points: [p, p],
      frame: { width: innerWidth, height: innerHeight, scrollX, scrollY },
      color:
        edit.priority === "high"
          ? "red"
          : edit.priority === "medium"
            ? "amber"
            : "blue",
    };
    rawStroke.current = next;
    pendingStroke.current = next;
    setStroke(next);
  }
  function moveStroke(e: ReactPointerEvent<SVGSVGElement>) {
    const old = rawStroke.current || pendingStroke.current;
    if (!old || !edit) return null;
    const p = { x: e.clientX + scrollX, y: e.clientY + scrollY };
    const last = old.points[old.points.length - 1];
    const moved = last.x !== p.x || last.y !== p.y;
    const points =
      old.kind === "draw"
        ? moved
          ? [...old.points.slice(0, 1499), p]
          : old.points
        : [old.points[0], p];
    const raw = { ...old, points };
    if (old.kind !== "measure") rawStroke.current = raw;
    const next = straight(raw, e.shiftKey);
    pendingStroke.current = next;
    setStroke(next);
    return next;
  }
  function pointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    moveStroke(e);
  }
  function pointerUp(e: ReactPointerEvent<SVGSVGElement>) {
    if (tool === "measure" || !pendingStroke.current) return;
    const mark = moveStroke(e);
    pendingStroke.current = null;
    rawStroke.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    if (mark) finishMark(mark);
  }
  async function addImage(file?: File) {
    if (!edit) return;
    const selected = edit;
    const node = resolve(selected.capture.selector);
    if (!file && !visible(node)) {
      setError("This element is no longer on the page");
      return;
    }
    const rect = node?.getBoundingClientRect() || selected.capture.rect;
    const imageFrame = {
      rect: {
        x: rect.x + scrollX,
        y: rect.y + scrollY,
        width: rect.width,
        height: rect.height,
      },
      viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY },
    };
    setBusy(true);
    setError("");
    let timer = 0;
    try {
      const image = await Promise.race([
        file ? imageFile(file) : snapshotImage(node!),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(
            () =>
              reject(
                new Error(
                  "Image capture timed out. Try uploading an image instead.",
                ),
              ),
            15000,
          );
        }),
      ]);
      setEdit((current) =>
        current?.id === selected.id
          ? {
              ...current,
              screenshot: image,
              imageFrame: file ? undefined : imageFrame,
              imageType: file ? "upload" : "capture",
              screenshotNote: file
                ? "Uploaded reference image."
                : "Selected element DOM rendering; fonts and external assets may differ.",
            }
          : current,
      );
      if (editRef.current?.id === selected.id) {
        const attachments = panelRoot.current.getElementById("qa-attachments");
        const attachmentsOpen = attachments && (nativeAttachments
          ? attachments.matches(":popover-open")
          : !attachments.hidden);
        if ((file || attachmentsOpen) && image !== selected.screenshot) imageFocus.current = selected.id;
        if (!file && attachmentsOpen) {
          if (nativeAttachments) attachments.hidePopover();
          else setAttachId(null);
          focusPanel(".image-preview");
        }
        setStatus("Image attached");
      }
    } catch (e) {
      noteError(e);
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  }
  function storageUnavailable() {
    setStatus(
      "Only comments in this tab are available. Browser storage cannot be read. Export before leaving.",
    );
  }
  function collectDrafts(project: Project) {
    if (cfg.discoverProject) return store.current.drafts;
    return drafts.collect(project, store.current, storageUnavailable);
  }
  function submitFromWidget() {
    if (fileMode) {
      void submitFile();
      return;
    }
    if (!project) return;
    setError("");
    try {
      const batch = store.current.pending || {
        id: storage.current ? submissionSlot().id : crypto.randomUUID(),
        projectId: project.id,
        title: short(document.title || "QA round", 160),
        annotations: collectDrafts(project),
      };
      if (signInFirst) {
        if (batch.projectId !== project.id)
          throw new Error("This saved round belongs to another project. Reconnect to that project to retry.");
        void submit(clone(batch));
        return;
      }
      setReview(clone(batch));
      setMode("review");
      focusPanel(".panel-review h2");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && storage.current) setUser(null);
      noteError(e);
    }
  }
  function openRounds() {
    setArchiveStatus("");
    setError("");
    setTray("rounds");
    focusPanel("#qa-rounds-heading");
  }
  async function copyRound(file: FeedbackFile) {
    setError("");
    const text = JSON.stringify(file, null, 2);
    const copied = await copyJson(text);
    setArchiveJson(copied ? "" : text);
    setArchiveStatus(copied ? `Round ${file.batch.round} JSON copied` : "Select and copy the JSON below");
    if (!copied) focusPanel("#qa-round-json");
  }
  async function submitFile(copiedFile?: FeedbackFile) {
    if (!project || !ready || sending.current) return;
    if (!navigator.locks) {
      setError("Use a browser with secure storage coordination to submit. Your comments are kept.");
      return;
    }
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await drafts.submitFile(project, {
        current: () => store.current,
        copiedFile,
        onUnavailable: storageUnavailable,
        update: (result) => {
          if (result.kind === "stale") {
            setFilePending(null);
            throw new Error("Another tab submitted these comments. Review the current list before submitting again.");
          }
          if (result.kind === "needs-copy") {
            setFilePending(result.file);
            setTray("drafts");
            focusPanel("#qa-json");
            setStatus("Copy the JSON below, then finish submission");
            return;
          }
          if (result.kind === "archived") {
            setFileRounds(result.rounds);
            return;
          }
          updateDrafts(result.saved);
          setFilePending(null);
          setRemoved(null);
          setOtherCount(collectDrafts(project).length - result.saved.drafts.length);
          setStatus(`Round ${result.round} submitted · JSON copied`);
          if (!panelWindow.current) {
            setTray(null);
            focusPanel("#qa-rail-drafts", ".qa-rail button[tabindex='0']");
          }
        },
      });
    } catch (e) { noteError(e); }
    finally { sending.current = false; setBusy(false); }
  }
  function submitToStudio(batch: BatchInput): Promise<ProtectedReceipt> {
    const win = popup.current;
    if (!win || win.closed || !relayActive.current) {
      disconnectRelay();
      return Promise.reject(new Error("Reconnect to Studio to submit this round. Your drafts are kept."));
    }
    const state = popupState.current, requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      function finish(error?: Error, receipt?: ProtectedReceipt) {
        clearInterval(closed);
        clearTimeout(timeout);
        window.removeEventListener("message", receive);
        if (error) reject(error);
        else resolve(receipt!);
      }
      function receive(event: MessageEvent) {
        if (!event.isTrusted || event.origin !== cfg.server || event.source !== win ||
            event.data?.type !== "qa-studio-submit-result" || event.data.state !== state ||
            event.data.requestId !== requestId) return;
        if (typeof event.data.error === "string") {
          finish(new ApiError(event.data.error, Number(event.data.status) || 500));
          return;
        }
        const result = protectedReceiptSchema.safeParse(event.data.batch);
        if (!result.success) finish(new Error("Studio returned an unexpected receipt. Your drafts are kept."));
        else finish(undefined, result.data);
      }
      const closed = window.setInterval(() => {
        if (win.closed) finish(new Error("The Studio window closed. Reconnect to check the submission. Your drafts are kept."));
      }, 400);
      const timeout = window.setTimeout(() => finish(new Error("Studio did not confirm this round. Retry to check it. Your drafts are kept.")), 25000);
      window.addEventListener("message", receive);
      try { win.postMessage({ type: "qa-studio-submit", state, requestId, key: submitKey.current, reviewerId: user?.id, batch }, cfg.server); }
      catch (error) { finish(error instanceof Error ? error : new Error("Studio could not receive the round. Your drafts are kept.")); }
    });
  }
  async function submit(draft?: BatchInput) {
    if (fileMode) return;
    let batch = draft || data.pending || review;
    if (!batch || busy || sending.current) return;
    if (!user && signInFirst) {
      setError("Connect before submitting.");
      return;
    }
    if (installationMismatch) {
      setError(
        "This preview needs its branch and build revision before you can submit. Your drafts are kept.",
      );
      return;
    }
    if (branchMismatch || revisionMismatch) {
      setError(
        "This preview does not match the configured branch and revision. Ask the project owner to update its QA settings.",
      );
      return;
    }
    if (
      project?.baseSha &&
      batch.annotations.some(
        (item) =>
          !item.capture.revision || item.capture.revision !== project?.baseSha,
      )
    ) {
      if (!data.pending) {
        setReview(null);
        setMode("list");
      }
      setError(
        "Some comments were captured on another build or have no recorded revision. Their original evidence is kept. Edit each affected draft and choose its element again to capture this build.",
      );
      return;
    }
    const grant = storage.current;
    const valid = batchInputSchema.strict().safeParse(batch);
    if ((!data.pending || grant) && !valid.success) {
      if (!data.pending) {
        setReview(null);
        setMode("list");
      }
      setError(
        batch.annotations.length > 50
          ? "A batch can contain up to 50 comments. Remove some drafts before reviewing again."
          : `This batch is not ready to submit: ${
              valid.error.issues[0]?.message || "Check the comments and title."
            } Your drafts are kept.`,
      );
      return;
    }
    if (grant && valid.success) {
      batch = valid.data;
      const failure = validateBatch(batch, grant.project, location.origin);
      if (failure) { setError(failure.message); return; }
    }
    if (
      (!data.pending || grant) &&
      new TextEncoder().encode(JSON.stringify(batch)).byteLength > batchLimit
    ) {
      if (!data.pending) {
        setReview(null);
        setMode("list");
      }
      setError(
        "This batch is too large to submit. Remove some attached images or comments, then review it again. Your drafts are kept.",
      );
      return;
    }
    let slot: SubmissionSlot | undefined;
    if (grant) {
      try {
        slot = submissionSlot(batch.id);
        if (!grant.reserved.includes(slot.id))
          rememberStorage({ ...grant, reserved: [...grant.reserved, slot.id] });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) setUser(null);
        noteError(error);
        return;
      }
    }
    const next = { ...store.current, pending: clone(batch), pendingStorage: grant ? true as const : undefined };
    if (!save(next)) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await (slot ? submitStored(slot, batch) : authenticatedSubmit ? api.current.submitAuthenticated(batch) :
        cfg.submitUrl ? new Api(cfg.submitUrl).submitAnonymous(batch) :
        api.current.token ? api.current.submit(batch) : submitToStudio(batch));
      const confirmed = "annotationIds" in saved ? saved.annotationIds : saved.annotations.map(a => a.id);
      if (
        saved.id !== batch.id ||
        saved.projectId !== (store.current.pending?.projectId ?? batch.projectId) ||
        confirmed.length !== batch.annotations.length ||
        !batch.annotations.every(a => confirmed.includes(a.id))
      )
        throw new Error(
          "The inbox did not confirm the complete batch. Keep the draft and retry.",
        );
      const ids = new Set(batch.annotations.map((a) => a.id));
      const updated = {
        ...store.current,
        drafts: store.current.drafts.filter((a) => !ids.has(a.id)),
        pending: null,
        pendingStorage: undefined,
        submitted: [
          {
            id: saved.id,
            title: batch.title.trim(),
            count: confirmed.length,
            at: "createdAt" in saved ? saved.createdAt : new Date().toISOString(),
          },
          ...store.current.submitted.filter((a) => a.id !== saved.id),
        ].slice(0, 100),
      };
      if (project) drafts.clearSubmittedPages(project, batch.annotations);
      if (!save(updated)) {
        updateDrafts(next);
        return;
      }
      if (slot) retireSlot(slot.id);
      else if (relayActive.current && !sameOrigin) {
        popup.current?.close();
        disconnectRelay();
      }
      setOtherCount(0);
      setMode("list");
      setReview(null);
      setStatus("Round submitted");
      if (!panelWindow.current) {
        setTray(null);
        focusPanel("#qa-rail-drafts", ".qa-rail button[tabindex='0']");
      }
    } catch (e) {
      if (slot && e instanceof ApiError && e.status === 409) {
        if (!save({ ...store.current, pending: null, pendingStorage: undefined })) {
          updateDrafts(next);
          return;
        }
        retireSlot(slot.id);
        setReview(null);
        setMode("list");
        setError("Another review used this submission slot. Your comments are kept. Submit again with a new slot.");
      } else if (signInFirst && e instanceof ApiError && e.status === 401) {
        if (grant) {
          storage.current = null;
          try { rememberStorage(null); } catch { /* The expired grant cannot submit. */ }
        }
        if (relay) {
          popup.current?.close();
          disconnectRelay();
          savedConnection.current = null;
          if (sameOrigin) {
            setStudioEmail("");
            try { sessionStorage.removeItem(consentKey); } catch { /* The expired session was cleared in memory. */ }
          }
        }
        clearConnection(batch.projectId);
        setTray(null);
        focusPanel("#qa-rail-comment", ".panel-list .tool-row button");
        setError("Your connection expired. Reconnect to submit this round. Your drafts are kept.");
      } else if (e instanceof ApiError && [400, 410, 413].includes(e.status)) {
        save({ ...store.current, pending: null });
        setReview(null);
        setMode("list");
        setError(
          e.status === 413
            ? "The inbox rejected this batch because it is too large. Remove some attached images or comments, then copy again. Your drafts are editable."
            : `The inbox rejected this batch: ${e.message} Your drafts are kept and editable. Correct them, then review again.`,
        );
      } else if (authenticatedSubmit) {
        const message = e instanceof ApiError ? e.message : "The round could not be submitted.";
        setError(`${message} Your drafts are kept. Try again.`);
      } else noteError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const bp = project ? breakpointAt(project, view.width) : null;
  const picking = mode === "pick" || mode === "gap-pick";
  const scope =
    edit && ["edit", "view", "draw"].includes(mode)
      ? edit.capture.breakpoint
      : bp;
  const space =
    pair.length === 2 && pair.every(visible) ? gapFor(pair[0], pair[1]) : null;
  const hoverRect =
    hover && visible(hover) ? hover.getBoundingClientRect() : null;
  const draftMarks =
    edit && ["edit", "view", "draw"].includes(mode) ? edit.marks : [];
  const offset = { x: view.x, y: view.y };
  const locked = (id: string) =>
    !fileMode && Boolean(data.pending?.annotations.some((a) => a.id === id));
  const localPreview = ["127.0.0.1", "localhost", "[::1]"].includes(
    location.hostname,
  );
  const installationMismatch =
    !fileMode &&
    Boolean(project?.baseSha) &&
    !localPreview &&
    (!cfg.branch.trim() || !/^[a-f0-9]{40}$/i.test(cfg.revision));
  const branchMismatch =
    !fileMode &&
    Boolean(cfg.branch && project && cfg.branch !== project.branch);
  const revisionMismatch =
    !fileMode &&
    Boolean(
      project &&
      /^[a-f0-9]{40}$/i.test(cfg.revision) &&
      cfg.revision.toLowerCase() !== project.baseSha.toLowerCase(),
    );
  const dockedList = mode === "list" && !panelHost;
  const showRounds = mode === "list" && tray === "rounds";
  const needsConnection = signInFirst && !user;
  const email = checkingSession ? "" : user?.email || studioEmail;
  const attribution = email ? `Feedback will be saved under ${email}.` : "";
  const canComment = Boolean(project && ready && !busy && !checkingSession && !needsConnection);
  const canUsePrimaryAction = canComment || (needsConnection && !busy && !checkingSession);
  const primaryLabel = checkingSession ? "Connecting…" : needsConnection ? `Connect to ${name}` : "Comment";
  const draftCount = shown.length + otherCount;
  const hasDrafts = draftCount > 0;
  const canSubmit = canComment && !filePending && (hasDrafts || Boolean(data.pending));
  const showSubmit = canSubmit || (busy && !needsConnection);
  const canConnect = signInFirst;
  const hasArchive = fileMode && fileRounds.length > 0;
  const trayShortcut = filePending
    ? "Pending submission"
    : olderBuild
      ? "Older drafts"
      : canConnect || (!project && error) ? "Review settings" : "";
  const fallbackRail = hasDrafts
    ? "qa-rail-drafts"
    : canUsePrimaryAction ? "qa-rail-comment" : "qa-rail-more";
  const activeRail =
    (railFocus === "qa-rail-comment" && !canUsePrimaryAction) ||
    (railFocus === "qa-rail-gap" && !canComment) ||
    (railFocus === "qa-rail-submit" && !canSubmit) ||
    (railFocus === "qa-rail-drafts" && !hasDrafts)
      ? fallbackRail
      : railFocus;
  const manualJson = showRounds ? archiveJson : filePending ? JSON.stringify(filePending, null, 2) : "";
  const jsonId = showRounds ? "qa-round-json" : "qa-json";
  const notice = error || (showRounds ? archiveStatus : status) || (offline ? "Offline. Drafts are saved locally." : "");
  const railNotice = !trayOpen ? (error || offline || roundSubmitted ? notice : attribution) : "";
  const panelNotice = notice || (mode === "list" && needsConnection ? attribution : "");
  const connectHint = needsConnection && attribution ? "qa-connect-email" : undefined;
  const undoNotice = removed && (
    <div className="undo-remove">
      <span id="qa-draft-removed" role="status">Draft removed</span>
      <button
        id="qa-undo-remove"
        type="button"
        aria-describedby="qa-draft-removed"
        onClick={undoRemove}
      >
        Undo
      </button>
    </div>
  );
  const panel =
    picking || mode === "draw" ? (
      <aside className="panel" aria-label={name}>
        <header className="panel-head">
          <span>{name}</span>
          <button onClick={dockPanel}>Return to page</button>
        </header>
        <div className="panel-body">
          <p>
            {mode === "draw"
              ? "Draw on the preview page"
              : "Select an element on the preview page"}
          </p>
          <button onClick={endPick}>Cancel</button>
        </div>
      </aside>
    ) : (
      <div
        className={`panel panel-${mode}${dockedList ? " drafts-tray" : ""}`}
        id={dockedList ? "qa-drafts-panel" : undefined}
        tabIndex={dockedList ? -1 : undefined}
        hidden={dockedList && !trayOpen}
        role={dockedList ? "region" : undefined}
        aria-label={dockedList ? (showRounds ? "Submitted rounds" : "Drafts") : undefined}
      >
        {mode === "edit" && edit ? (
          <header className="panel-head composer-head">
            <h2>{shown.some((item) => item.id === edit.id) ? "Edit comment" : "Add comment"}</h2>
            <div className="head-tools">
              <button type="button" className="back" onClick={reselect}>
                <IconPointer size={13} aria-hidden="true" />
                Reselect
              </button>
              {panelHost && (
                <button type="button" className="icon-button" aria-label="Return to page" onClick={dockPanel}>
                  <IconExternalLink size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </header>
        ) : (
          <>
            <header className="panel-head">
              <div>
                <span className="brand">
                  {logo && <img src={logo} alt="" />}
                  <span>{name}</span>
                </span>
              </div>
              {dockedList && scope && (
                <span className="tray-viewport">{scope.label} {view.width}px</span>
              )}
              {!dockedList && (
                <div className="head-tools">
                  <button
                    className="pin-toggle"
                    aria-label={pins ? "Hide comment pins" : "Show comment pins"}
                    aria-pressed={pins}
                    onClick={togglePins}
                  >
                    {pins ? <IconEye size={14} aria-hidden="true" /> : <IconEyeOff size={14} aria-hidden="true" />}Pins
                  </button>
                  <button
                    className="icon-button"
                    aria-label={panelHost ? "Return to page" : "Open in window"}
                    onClick={panelHost ? dockPanel : detachPanel}
                  >
                    <IconExternalLink size={14} aria-hidden="true" />
                  </button>
                  <button
                    className="icon-button"
                    aria-label={`Close ${name}`}
                    disabled={busy}
                    onClick={() => (panelHost ? dockPanel() : togglePanel(false))}
                  >
                    <IconX size={16} aria-hidden="true" />
                  </button>
                </div>
              )}
            </header>
            {scope && !dockedList && (
              <div className="scope-bar">
                <strong>Viewing {bp?.label || scope.label}</strong>
                <span>{view.width}px</span>
              </div>
            )}
          </>
        )}
        <div className="panel-body">
          {installationMismatch && (
            <p className="warning">
              This preview needs its branch and build revision before you can
              submit. Your drafts can still be saved.
            </p>
          )}
          {branchMismatch && (
            <p className="warning">
              This preview's branch differs from the configured project.
              Submission is disabled.
            </p>
          )}
          {revisionMismatch && (
            <p className="warning">
              Preview revision differs from the configured project. Submission
              is disabled until its QA settings match this deploy.
            </p>
          )}
          {!project && (
            <div className="empty">
              <p>Loading review tools…</p>
              {error && <button onClick={() => void load()}>Retry settings</button>}
            </div>
          )}
          {project && mode === "list" && (
            <>
              {showRounds ? (
                <>
                  {!dockedList && (
                    <button type="button" className="back" onClick={() => setTray("drafts")}>
                      <IconChevronLeft size={14} aria-hidden="true" />
                      Back to drafts
                    </button>
                  )}
                  <div className="section-head">
                    <h2 id="qa-rounds-heading" tabIndex={-1}>Submitted rounds</h2>
                  </div>
                  <ol className="submitted-list">
                    {fileRounds.map((file) => (
                      <li className="submitted-link" key={file.batch.id}>
                        <span>
                          Round {file.batch.round}
                          <small>{file.batch.annotations.length} {file.batch.annotations.length === 1 ? "comment" : "comments"}</small>
                        </span>
                        <button
                          type="button"
                          aria-label={`Copy Round ${file.batch.round} JSON`}
                          onClick={() => void copyRound(file)}
                        >
                          Copy JSON
                        </button>
                      </li>
                    ))}
                  </ol>
                </>
              ) : (
                <>
                  {!dockedList && (
                    <div className="tool-row">
                      <button
                        className="primary"
                        aria-describedby={panelNotice === attribution ? connectHint : undefined}
                        disabled={!canUsePrimaryAction}
                        onClick={() => needsConnection ? connect() : beginPick("pick")}
                      >
                        {needsConnection && !checkingSession ? !studioEmail && <IconExternalLink size={16} aria-hidden="true" /> : <IconMessage2 size={16} aria-hidden="true" />}
                        {primaryLabel}
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={!canSubmit}
                        onClick={submitFromWidget}
                      >
                        {busy ? "Submitting…" : "Submit QA"}
                      </button>
                    </div>
                  )}
                  {(!dockedList || hasDrafts) && (
                    <>
                      <div className="section-head">
                        <h2>
                          {fileMode && !dockedList
                            ? `Round ${Math.max(0, ...fileRounds.map((round) => round.batch.round || 0)) + 1}`
                            : "Drafts"} <span>{shown.length}</span>
                        </h2>
                      </div>
                      {!hasDrafts && (
                        <div className="empty">
                          <p>No comments yet</p>
                        </div>
                      )}
                    </>
                  )}
                  {(!dockedList || (trayOpen && hasDrafts)) && undoNotice}
                  <ol className="draft-list">
                    {shown.map((item, i) => (
                      <li key={item.id} data-draft-id={item.id}>
                        <div className="item-title">
                          <span
                            className={`number priority-${item.priority}`}
                            role="img"
                            title={`${priorityNames[item.priority]} priority`}
                            aria-label={`Comment ${i + 1}, ${
                              priorityNames[item.priority]
                            } priority`}
                          >
                            {i + 1}
                          </span>
                          <strong>{place(item)}</strong>
                          <span className="meta">{targetLabel(item)}</span>
                        </div>
                        <p className="comment-text">{item.comment}</p>
                        <div className="item-actions">
                          <button onClick={() => openDraft(item)}>
                            {locked(item.id) ? "View" : "Edit"}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ol>
                  {!dockedList && (
                    <details className="extra-tools">
                      <summary>Tools</summary>
                      <button
                        disabled={!ready || busy || needsConnection}
                        onClick={() => beginPick("gap-pick")}
                      >
                        <IconRuler2 size={14} aria-hidden="true" />
                        Gap
                      </button>
                    </details>
                  )}
                  {!dockedList && (
                    <p className={fileMode ? "note export-note" : "note"}>
                      {fileMode ? "Saved locally" : "Drafts save locally until submitted"}
                      {!!otherCount && ` · ${otherCount} on other pages`}
                    </p>
                  )}
                  {dockedList && otherCount > 0 && (
                    <p className="note">{otherCount} on other pages</p>
                  )}
                  {canConnect && user && (
                    <div className="connected">
                      <IconCheck size={13} aria-hidden="true" />
                      <span>Connected as {user.email || user.name}</span>
                      <button type="button" disabled={busy || checkingSession} onClick={connect}>
                        Reconnect
                      </button>
                    </div>
                  )}
                  {!dockedList && hasArchive && !filePending && (
                    <button type="button" onClick={openRounds}>Submitted rounds</button>
                  )}
                  {olderBuild && (
                    <details className="archive-note">
                      <summary>Older drafts</summary>
                      <p className="note">
                        Older builds are kept separately and excluded from this
                        export
                      </p>
                    </details>
                  )}
                </>
              )}
              {fileMode && manualJson && (
                <>
                  <label htmlFor={jsonId}>JSON</label>
                  <textarea
                    id={jsonId}
                    className="report"
                    readOnly
                    value={manualJson}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  {filePending && !showRounds && <div className="item-actions">
                    <button type="button" disabled={busy} onClick={() => void submitFile(filePending)}>Finish submission</button>
                    <button type="button" disabled={busy} onClick={() => { setFilePending(null); setStatus(""); }}>Cancel submission</button>
                  </div>}
                </>
              )}
            </>
          )}
          {edit && (mode === "edit" || mode === "view") && (
            <>
              {mode === "view" && (
                <div className="edit-nav">
                  <button type="button" className="back" onClick={leaveEditor}>
                    <IconChevronLeft size={14} aria-hidden="true" />
                    Back
                  </button>
                </div>
              )}
              <form
                id="qa-comment-form"
                aria-label="QA comment"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveDraft();
                }}
              >
                {mode === "edit" && (
                  <div className="composer-context">
                    <span title={place(edit)}>{place(edit)}</span>
                    <span>{bp?.label || edit.capture.breakpoint.label} {view.width}px</span>
                  </div>
                )}
                <div className="field">
                  <textarea
                    id="qa-comment"
                    aria-label="Comment"
                    maxLength={4000}
                    value={edit.comment}
                    readOnly={mode === "view"}
                    required
                    onChange={(e) =>
                      setEdit({ ...edit, comment: e.target.value })
                    }
                    placeholder="What needs changing?"
                  />
                </div>
                {mode === "edit" && (
                  <div className="composer-tools">
                    <div
                      className="markup-tools"
                      role="group"
                      aria-label="Markup and attachments"
                    >
                      <button
                        type="button"
                        aria-label="Arrow"
                        title="Arrow"
                        onClick={() => startDrawing("arrow")}
                      >
                        <IconArrowUpRight size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Draw"
                        title="Draw"
                        onClick={() => startDrawing("draw")}
                      >
                        <IconPencil size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Line"
                        title="Line"
                        onClick={() => startDrawing("line")}
                      >
                        <IconMinus size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Circle"
                        title="Circle"
                        onClick={() => startDrawing("circle")}
                      >
                        <IconCircle size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Undo last markup"
                        title="Undo last markup"
                        disabled={!edit.marks.length}
                        onClick={() =>
                          setEdit({ ...edit, marks: edit.marks.slice(0, -1) })
                        }
                      >
                        <IconArrowBackUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Attach"
                        title="Attach"
                        popoverTarget={nativeAttachments ? "qa-attachments" : undefined}
                        aria-controls="qa-attachments"
                        aria-expanded={nativeAttachments ? undefined : attachId === edit.id}
                        onClick={nativeAttachments ? undefined : () =>
                          setAttachId(attachId === edit.id ? null : edit.id)
                        }
                      >
                        <IconPaperclip size={14} aria-hidden="true" />
                        <span className="attach-label">Attach</span>
                      </button>
                    </div>
                    <div
                      id="qa-attachments"
                      className="image-tools"
                      popover={nativeAttachments ? "auto" : undefined}
                      ref={nativeAttachments ? watchAttachments : undefined}
                      hidden={!nativeAttachments && attachId !== edit.id}
                      role="group"
                      aria-label="Attachments"
                    >
                      <div className="tool-row">
                        <label className="upload-button">
                          Upload image
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            disabled={busy}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              e.target.value = "";
                              if (file) void addImage(file);
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void addImage()}
                        >
                          {busy ? "Adding image…" : "Capture element"}
                        </button>
                      </div>
                      <div className="field">
                        <label htmlFor="qa-video">Recording link</label>
                        <input
                          id="qa-video"
                          type="url"
                          placeholder="https://www.loom.com/share/…"
                          value={edit.video || ""}
                          onChange={(e) =>
                            setEdit({
                              ...edit,
                              video: e.target.value || undefined,
                            })
                          }
                        />
                      </div>
                    </div>
                  </div>
                )}
                <div className="scope-fields">
                  <fieldset className="target-tools">
                    <legend>Applies to</legend>
                    <div className="device-choices">
                      {devices.map(({ id, label, Icon }) => {
                        const target = targetsOf(edit);
                        const selected = target.breakpoints.includes(id);
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-label={label}
                            title={label}
                            aria-pressed={selected}
                            aria-disabled={
                              selected && target.breakpoints.length === 1
                            }
                            disabled={mode === "view"}
                            onClick={() => {
                              const next = selected
                                ? target.breakpoints.filter((value) => value !== id)
                                : [...target.breakpoints, id];
                              if (next.length)
                                setEdit({
                                  ...edit,
                                  targets: { ...target, breakpoints: next },
                                });
                            }}
                          >
                            <Icon size={24} aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>
                  <fieldset className="target-tools">
                    <legend>Width range (px)</legend>
                    <div className="width-fields">
                      {(["min", "max"] as const).map((key) => (
                        <Fragment key={key}>
                          {key === "max" && <span aria-hidden="true">to</span>}
                          <input
                            name={key === "min" ? "minWidth" : "maxWidth"}
                            aria-label={key === "min" ? "From width" : "To width"}
                            type="number"
                            inputMode="numeric"
                            min={key === "min" ? 0 : 1}
                            max={20000}
                            step={1}
                            placeholder={key === "min" ? "Min" : "Max"}
                            value={edit.targets?.[key] ?? ""}
                            readOnly={mode === "view"}
                            onChange={(e) =>
                              setEdit({
                                ...edit,
                                targets: {
                                  ...targetsOf(edit),
                                  [key]:
                                    e.target.value === ""
                                      ? undefined
                                      : Number(e.target.value),
                                },
                              })
                            }
                          />
                        </Fragment>
                      ))}
                    </div>
                  </fieldset>
                </div>
                <div className="composer-priority">
                  <span id="qa-priority">Priority</span>
                  <div className="priority-tools" role="group" aria-labelledby="qa-priority">
                    {(["low", "medium", "high"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={`priority-choice priority-${value}`}
                        aria-pressed={edit.priority === value}
                        disabled={mode === "view"}
                        onClick={() => setEdit({ ...edit, priority: value })}
                      >
                        <span className="priority-dot" aria-hidden="true" />
                        {priorityNames[value]}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="repeat-ask">
                  <input
                    type="checkbox"
                    checked={edit.repeatAsk === true}
                    disabled={mode === "view"}
                    onChange={(e) => setEdit({ ...edit, repeatAsk: e.currentTarget.checked || undefined })}
                  />
                  Repeat ask
                </label>
                {edit.screenshot && (
                  <figure className="image-preview" tabIndex={mode === "edit" ? -1 : undefined}>
                    <CapturePreview
                      item={edit}
                      onLoad={(node) => {
                        if (imageFocus.current === edit.id) {
                          imageFocus.current = "";
                          node.scrollIntoView({
                            block: "center",
                            behavior: "instant",
                          });
                        }
                      }}
                    />
                    <figcaption>
                      Image attached
                      {mode === "edit" && (
                        <button
                          type="button"
                          onClick={() =>
                            setEdit({
                              ...edit,
                              screenshot: null,
                              imageFrame: undefined,
                              imageType: undefined,
                              screenshotNote: "No image attached.",
                            })
                          }
                        >
                          Remove image
                        </button>
                      )}
                    </figcaption>
                  </figure>
                )}
                {mode === "view" && edit.video && (
                  <a
                    href={edit.video}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View recording
                  </a>
                )}
              </form>
            </>
          )}
          {!fileMode &&
            mode === "review" &&
            (data.pending || review) &&
            (() => {
              const batch = data.pending || review!;
              return (
                <>
                  <button
                    className="back"
                    disabled={busy}
                    onClick={leaveEditor}
                  >
                    <IconChevronLeft size={14} aria-hidden="true" />
                    Back
                  </button>
                  <h2 tabIndex={-1}>Submit QA round</h2>
                  <label htmlFor="qa-title">Round title</label>
                  <input
                    id="qa-title"
                    maxLength={160}
                    value={batch.title}
                    disabled={(!fileMode && Boolean(data.pending)) || busy}
                    onChange={(e) => {
                      setReview({ ...batch, title: e.target.value });
                    }}
                  />
                  {batch.annotations.map((item, i) => (
                    <article className="review-item" key={item.id}>
                      <div className="item-title">
                        <strong>
                          {i + 1}. {short(item.capture.element, 90)}
                        </strong>
                        <span className={`priority priority-${item.priority}`}>
                          {priorityNames[item.priority]}
                        </span>
                      </div>
                      <p className="comment-text">{item.comment}</p>
                      <p className="meta">
                        {item.repeatAsk && "Repeat ask · "}{targetLabel(item)} · captured at{" "}
                        {item.capture.viewport.width}px
                      </p>
                    </article>
                  ))}
                  {needsConnection && (
                    <button className="wide connect" onClick={connect}>
                      Connect to {name}
                    </button>
                  )}

                  <>
                    <button
                      className="primary wide submit-round"
                      aria-busy={busy}
                      disabled={
                        busy ||
                        needsConnection ||
                        installationMismatch ||
                        branchMismatch ||
                        revisionMismatch ||
                        !batch.title.trim() ||
                        !ready
                      }
                      onClick={() => void submit()}
                    >
                      {busy
                        ? <><IconLoader2 className="submit-spinner" size={14} aria-hidden="true" /> Submitting…</>
                        : data.pending
                          ? "Retry submission"
                          : "Submit round"}
                    </button>
                    <p className="note">Saves this round for review</p>
                  </>
                </>
              );
            })()}
        </div>
        {edit && mode === "edit" && (
          <footer className="edit-actions">
            {data.drafts.some((item) => item.id === edit.id) && (
              <button
                type="button"
                className="remove-comment"
                onClick={removeDraft}
              >
                Remove comment
              </button>
            )}
            <button type="button" className="cancel-edit" disabled={busy} onClick={leaveEditor}>
              Cancel
            </button>
            <button
              className="primary"
              type="submit"
              form="qa-comment-form"
              disabled={busy}
            >
              Save comment
            </button>
          </footer>
        )}
        {panelNotice && (!dockedList || trayOpen) && (
          <footer className={error ? "panel-status has-error" : "panel-status"}>
            <p id={panelNotice === attribution ? connectHint : undefined} role={error ? "alert" : "status"}>{panelNotice}</p>
          </footer>
        )}
      </div>
    );
  return (
    <>
      <svg
        className={`page-layer ${mode === "draw" ? "drawing" : ""}`}
        aria-label={mode === "draw" ? `${tool} canvas` : undefined}
        aria-hidden={mode === "draw" ? undefined : true}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={() => {
          pendingStroke.current = null;
          rawStroke.current = null;
          setStroke(null);
        }}
        onLostPointerCapture={() => {
          pendingStroke.current = null;
          rawStroke.current = null;
          setStroke(null);
        }}
      >
        {hoverRect && picking && (
          <rect
            x={hoverRect.x}
            y={hoverRect.y}
            width={hoverRect.width}
            height={hoverRect.height}
            className="target-outline"
          />
        )}
        {pair.filter(visible).map((node, i) => {
          const r = node.getBoundingClientRect();
          return (
            <rect
              key={i}
              x={r.x}
              y={r.y}
              width={r.width}
              height={r.height}
              className="spacing-parent"
            />
          );
        })}
        {space?.gaps.map((gap, i) => (
          <g key={i} className="gap-mark">
            <line
              x1={gap.points[0].x}
              y1={gap.points[0].y}
              x2={gap.points[1].x}
              y2={gap.points[1].y}
            />
            {gap.points.map((p, j) => (
              <path
                key={j}
                d={
                  gap.axis === "x"
                    ? `M${p.x},${p.y - 4}v8`
                    : `M${p.x - 4},${p.y}h8`
                }
              />
            ))}
            <text
              x={(gap.points[0].x + gap.points[1].x) / 2 + 8}
              y={(gap.points[0].y + gap.points[1].y) / 2 - 8}
            >
              {round(gap.value)}px
            </text>
          </g>
        ))}
        {draftMarks.map((mark) => {
          const placed = edit && placeMark(mark, edit);
          return placed ? (
            <MarkShape key={mark.id} mark={placed} offset={offset} />
          ) : null;
        })}
        {stroke && <MarkShape mark={stroke} offset={offset} />}
      </svg>
      {pins &&
        !picking &&
        mode !== "draw" &&
        shown.map((item, i) => {
          if (
            item.capture.path !== location.pathname ||
            !bp ||
            !appliesAt(item, view.width, bp)
          )
            return null;
          const node = resolve(item.capture.selector);
          if (!visible(node)) return null;
          const position = pinPosition(item.capture, node.getBoundingClientRect(), view);
          if (!position) return null;
          return (
            <button
              key={item.id}
              className={`pin priority-${item.priority}`}
              style={position}
              aria-label={`Comment ${i + 1}, ${
                priorityNames[item.priority]
              } priority: ${short(item.comment, 70)}`}
              onClick={() => openDraft(item)}
            >
              {i + 1}
            </button>
          );
        })}
      {((picking && mode !== "gap-pick") || mode === "draw") && (
        <div className={mode === "pick" ? "pick-bar corner-picker" : "pick-bar"}>
          <IconPointer size={16} aria-hidden="true" />
          <p>
            {mode === "pick"
              ? "Select an element"
              : tool === "measure"
                ? "Click two points to measure"
                : tool === "arrow"
                  ? "Drag an arrow"
                  : tool === "line"
                    ? "Drag a line"
                    : tool === "circle"
                      ? "Drag a circle"
                      : "Draw on the page"}
            {picking && <span>Or focus an element and press Enter</span>}
            {mode === "draw" && tool !== "measure" && (
              <span>
                {tool === "circle"
                  ? "Hold Shift for a perfect circle"
                  : "Hold Shift for straight lines"}
              </span>
            )}
          </p>
          <button onClick={endPick}>Cancel</button>
        </div>
      )}
      {mode === "gap-pick" && (
        <div className="spacing-bar" role="group" aria-label="Gap controls">
          <span>
            {!pair.length
              ? "Select first element"
              : pair.length === 1
                ? "Select second element"
                : space?.gaps.length
                  ? space.gaps
                      .map(
                        (g) =>
                          `${g.axis === "x" ? "Horizontal" : "Vertical"}: ${round(
                            g.value,
                          )}px`,
                      )
                      .join(" · ")
                  : "Elements overlap"}
          </span>
          <small className="gap-targets" aria-label="Gap targets">{pair.map(node=>node.localName+(node.id?`#${node.id}`:"")).join(" / ")}</small>
          <small className="exact-hint">Option/Alt: exact element</small>
          {pair.length > 0 && (
            <button onClick={() => setPair([])}>Reset</button>
          )}
          {space && (
            <button onClick={() => choose(pair[0], undefined, true)}>
              Comment
            </button>
          )}
          <button aria-label="Close gap" onClick={endPick}>
            <IconX size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {panelHost
        ? createPortal(
            picking || mode === "draw" ? panel : <aside aria-label={name}>{panel}</aside>,
            panelHost,
          )
        : open && !picking && mode !== "draw" && (
            <aside aria-label={name}>
              {dockedList && (
                <>
                  <div
                    role="toolbar"
                    aria-label={`${name} toolbar`}
                    className="qa-rail"
                    onFocus={(event) => setRailFocus((event.target as HTMLElement).id)}
                    onKeyDown={(event) => {
                      const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
                      moveControlFocus(event, rtl ? "ArrowRight" : "ArrowLeft", rtl ? "ArrowLeft" : "ArrowRight");
                    }}
                  >
                    <button
                      id="qa-rail-comment"
                      type="button"
                      className="primary rail-comment"
                      aria-describedby={(trayOpen ? panelNotice : railNotice) === attribution ? connectHint : undefined}
                      tabIndex={activeRail === "qa-rail-comment" ? 0 : -1}
                      disabled={!canUsePrimaryAction}
                      onClick={() => needsConnection ? connect() : beginPick("pick")}
                    >
                      {needsConnection && !checkingSession ? !studioEmail && <IconExternalLink size={15} aria-hidden="true" /> : <IconMessage2 size={15} aria-hidden="true" />}
                      {primaryLabel}
                    </button>
                    <button
                      id="qa-rail-drafts"
                      hidden={!hasDrafts}
                      inert={!hasDrafts}
                      disabled={!hasDrafts}
                      type="button"
                      className="rail-drafts"
                      tabIndex={activeRail === "qa-rail-drafts" ? 0 : -1}
                      aria-expanded={tray === "drafts"}
                      aria-controls="qa-drafts-panel"
                      onClick={() => {
                        if (tray === "rounds") {
                          setStatus("");
                          setError("");
                        }
                        setTray(tray === "drafts" ? null : "drafts");
                        if (tray !== "drafts") focusPanel("#qa-drafts-panel");
                      }}
                    >
                      Drafts <span className="rail-count">{draftCount}</span>
                      <IconChevronUp size={14} aria-hidden="true" />
                    </button>
                    <button
                      id="qa-rail-submit"
                      hidden={!showSubmit}
                      inert={!showSubmit}
                      type="button"
                      tabIndex={activeRail === "qa-rail-submit" ? 0 : -1}
                      disabled={!canSubmit}
                      aria-label={busy ? "Submitting…" : "Submit QA"}
                      aria-busy={busy}
                      onClick={submitFromWidget}
                    >
                      {busy ? (
                        <>
                          <IconLoader2 className="submit-spinner" size={14} aria-hidden="true" />
                          <span className="rail-submit-detail">Submitting…</span>
                        </>
                      ) : <span>Submit<span className="rail-submit-detail"> QA</span></span>}
                    </button>
                    <button
                      id="qa-rail-gap"
                      type="button"
                      className="icon-button"
                      tabIndex={activeRail === "qa-rail-gap" ? 0 : -1}
                      disabled={!canComment}
                      aria-label="Measure gap"
                      title="Measure gap"
                      onClick={() => beginPick("gap-pick")}
                    >
                      <IconRuler2 size={18} aria-hidden="true" />
                    </button>
                    <button
                      id="qa-rail-more"
                      type="button"
                      className="icon-button rail-more"
                      tabIndex={activeRail === "qa-rail-more" ? 0 : -1}
                      popoverTarget="qa-more-tools"
                      aria-expanded={moreOpen}
                      aria-label="More tools"
                      onClick={() => setTray(null)}
                    >
                      <IconDots size={16} aria-hidden="true" />
                    </button>
                  </div>
                  <div
                    id="qa-more-tools"
                    className="qa-more"
                    popover="auto"
                    role="group"
                    aria-label="More tools"
                    ref={watchMore}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        closeMore();
                      } else if (event.key === "Tab") {
                        const menu = event.currentTarget;
                        window.setTimeout(() => menu.hidePopover(), 0);
                      } else {
                        moveControlFocus(event, "ArrowUp", "ArrowDown");
                      }
                    }}
                  >
                    {!fileMode && (
                      <a href={`${cfg.server}/`} target="_blank" rel="noopener noreferrer" tabIndex={-1} onClick={closeMore}>
                        Open dashboard
                      </a>
                    )}
                    {hasArchive && !filePending && (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-controls="qa-drafts-panel"
                        onClick={() => {
                          closeMore();
                          openRounds();
                        }}
                      >
                        Submitted rounds
                      </button>
                    )}
                    {!hasDrafts && trayShortcut && (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-controls="qa-drafts-panel"
                        onClick={() => {
                          closeMore();
                          setTray("drafts");
                          focusPanel("#qa-drafts-panel");
                        }}
                      >
                        {trayShortcut}
                      </button>
                    )}
                    <button type="button" tabIndex={-1} onClick={() => {
                      closeMore();
                      togglePins();
                    }}>{pins ? "Hide pins" : "Show pins"}</button>
                    <button type="button" tabIndex={-1} onClick={() => {
                      closeMore();
                      detachPanel();
                    }}>Open in window</button>
                    <button
                      type="button"
                      tabIndex={-1}
                      disabled={busy}
                      aria-keyshortcuts={toolbarShortcut}
                      onClick={() => togglePanel(false)}
                    >
                      Hide toolbar
                      <kbd aria-hidden="true">{toolbarShortcut}</kbd>
                    </button>
                  </div>
                  {!trayOpen && (undoNotice || railNotice) && (
                    <div className="rail-status">
                      {undoNotice}
                      {railNotice && (
                        <div className={error ? "panel-status has-error" : "panel-status"}>
                          <p id={railNotice === attribution ? connectHint : undefined} role={error ? "alert" : "status"}>{railNotice}</p>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
              {panel}
            </aside>
          )}
      {(!open || panelHost) && !picking && mode !== "draw" && (
        <button
          className="launcher"
          disabled={busy}
          aria-label={`Open ${name}`}
          aria-expanded={open}
          aria-keyshortcuts={mode === "list" && !panelHost ? toolbarShortcut : undefined}
          onClick={() =>
            panelHost ? panelWindow.current?.focus() : togglePanel(!open)
          }
        >
          {logo ? <img src={logo} alt="" /> : <IconMessage2 size={16} aria-hidden="true" />}
          <span className="launcher-name">
            {cfg.brand?.name?.trim() || "QA"}
          </span>
          {data.drafts.length > 0 && (
            <span className="launcher-count">{data.drafts.length}</span>
          )}
        </button>
      )}
    </>
  );
}

function usePopoverRef(sync?: (menu: HTMLDivElement, shown: boolean) => void) {
  const current = useRef<HTMLDivElement | null>(null);
  const toggle = useCallback((event: Event) => {
    const menu = event.currentTarget as HTMLDivElement;
    const shown = menu.matches(":popover-open");
    menu.toggleAttribute("inert", !shown);
    sync?.(menu, shown);
  }, [sync]);
  return useCallback((menu: HTMLDivElement | null) => {
    current.current?.removeEventListener("toggle", toggle);
    current.current = menu;
    menu?.addEventListener("toggle", toggle);
  }, [toggle]);
}

function CapturePreview({
  item,
  onLoad,
}: {
  item: Annotation;
  onLoad: (node: Element) => void;
}) {
  if (!item.screenshot) return null;
  if (item.imageType === "upload" || !item.marks.length) {
    return (
      <img
        src={item.screenshot}
        alt="Attached image"
        onLoad={(event) => onLoad(event.currentTarget)}
      />
    );
  }

  const rect = item.imageFrame?.rect ?? item.capture.rect;
  const marks = item.marks.map((mark) => placeCapturedMark(mark, item));
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.width;
  let bottom = rect.y + rect.height;
  // Include the stroke and arrowhead when markup extends outside the crop.
  const pad = 14;
  for (const mark of marks) {
    for (const point of mark.points) {
      left = Math.min(left, point.x - pad);
      top = Math.min(top, point.y - pad);
      right = Math.max(right, point.x + pad);
      bottom = Math.max(bottom, point.y + pad);
    }
  }
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);

  return (
    <svg
      className="capture-image"
      viewBox={`${left} ${top} ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label="Captured element and markup"
    >
      <image
        href={item.screenshot}
        x={rect.x}
        y={rect.y}
        width={rect.width}
        height={rect.height}
        preserveAspectRatio="none"
        onLoad={(event) => onLoad(event.currentTarget.ownerSVGElement ?? event.currentTarget)}
      />
      {marks.map((mark) => <MarkShape key={mark.id} mark={mark} />)}
    </svg>
  );
}

export function mountWidget(
  opts: Omit<QAStudioProps, "enabled"> = {},
  extension?: { store: DraftStore; studioUrl?: string },
) {
  if (window.QAStudio) return () => {};
  const host = document.createElement("div");
  host.id = "qa-studio-root";
  const brand = {
    name:
      typeof opts.brand?.name === "string"
        ? opts.brand.name.trim().slice(0, 160)
        : undefined,
    logo: typeof opts.brand?.logo === "string" ? opts.brand.logo : undefined,
  };
  const accent = opts.brand?.accent;
  if (typeof accent === "string" && /^#[\da-f]{6}$/i.test(accent)) {
    const rgb = [1, 3, 5].map((i) => {
      const channel = parseInt(accent.slice(i, i + 2), 16) / 255;
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    const light = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    host.style.setProperty("--qa-accent", accent);
    host.style.setProperty("--qa-on-accent", light > 0.179 ? "#000" : "#fff");
  }
  const shadow = host.attachShadow({ mode: "open" });
  if (extension) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    shadow.adoptedStyleSheets = [sheet];
  } else {
    const style = document.createElement("style");
    style.textContent = css;
    shadow.append(style);
  }
  const mount = document.createElement("div");
  shadow.append(mount);
  document.body.append(host);
  let studio: URL | undefined;
  const studioUrl = opts.studio?.url ?? extension?.studioUrl;
  const discoverProject = Boolean(extension?.studioUrl && !opts.studio);
  if (studioUrl) {
    studio = new URL(studioUrl);
    if (
      !["http:", "https:"].includes(studio.protocol) ||
      studio.username ||
      studio.password ||
      (opts.studio && !opts.studio.project.trim())
    )
      throw new Error("Use a valid QA Studio URL and project ID.");
  }
  function submissionOrigin(value?: string) {
    if (!value) return "";
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
      throw new Error("Use an exact submission service origin.");
    return url.origin;
  }
  const submitUrl = submissionOrigin(opts.studio?.submitUrl);
  const authenticatedSubmitUrl = submissionOrigin(opts.studio?.authenticatedSubmitUrl);
  if (authenticatedSubmitUrl && (submitUrl || !studio))
    throw new Error("Use one submission service with a QA Studio URL.");
  if (authenticatedSubmitUrl && [new URL(authenticatedSubmitUrl), studio!].some(url =>
    url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  )) throw new Error("Use HTTPS for the authenticated submission service and QA Studio.");
  const cfg: WidgetConfig = {
    extensionStore: extension?.store,
    mode: studio ? "server" : "file",
    repo: "",
    branch: "",
    revision: "",
    breakpoints: opts.breakpoints || defaultBreakpoints,
    brand,
    server: studio?.origin || location.origin,
    submitUrl,
    authenticatedSubmitUrl,
    discoverProject,
    project: opts.studio?.project || "page-feedback",
    appName: brand.name || "Page feedback",
    host,
    shadow,
  };
  const root = createRoot(mount);
  let disposed = false;
  const api = {
    pagePath: location.pathname,
    destroy() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      host.remove();
      if (window.QAStudio === api) delete window.QAStudio;
      queueMicrotask(() => root.unmount());
    },
  };
  let page = "";
  const render = () => {
    page = pageUrl();
    api.pagePath = location.pathname;
    root.render(<Widget key={page} cfg={cfg} />);
  };
  const timer = window.setInterval(() => {
    if (page !== pageUrl()) render();
  }, 250);
  window.QAStudio = api;
  render();
  return api.destroy;
}
