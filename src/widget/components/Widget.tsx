import styles from "./Widget.module.scss";
import toolbarStyles from "./ReviewToolbar.module.scss";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { MessageSquareText } from "lucide-react";
import {
  breakpointAt,
  breakpointSchema,
  validBreakpointRanges,
  type Annotation,
  type DrawingTool,
  type Point,
  type Project,
} from "@/widget/model";
import {
  backdropSuffix,
  capturePageUrl,
  captureTarget,
  imageFile,
  resolve,
  snapshotImage,
  visible,
} from "@/widget/capture";
import { PageOverlay } from "./PageOverlay";
import { ReviewPanel } from "./ReviewPanel";
import { closeMoreTools, ReviewToolbar, toolbarShortcut, useToolbarShortcuts } from "./ReviewToolbar";
import { attachmentsMenu } from "./CommentEditor";
import { useDrawing } from "./useDrawing";
import { useElementPicker } from "./useElementPicker";
import { useDrafts } from "@/widget/drafts";
import type { PreviewAccess, ProjectConnection } from "@/widget/send-round";
import { cancelReturnsToEditor, reviewFlow, startFlow, type Tray } from "@/widget/widget-state";

export type WidgetConfig = {
  /** Set when the script tag names a project. Without it the widget only copies JSON. */
  connection?: ProjectConnection;
  dashboardUrl: string;
  brand?: { name?: string; logo?: string; accent?: string };
  breakpoints: Project["breakpoints"];
  host: HTMLElement;
  shadow: ShadowRoot;
};

const parseBreakpoints = (value: unknown) => {
  if (!Array.isArray(value) || value.length !== 3)
    throw new Error("This preview needs three configured breakpoint ranges.");
  const ranges = value.map((range) => breakpointSchema.parse(range));
  if (!validBreakpointRanges(ranges))
    throw new Error("This preview's breakpoint ranges overlap or leave a gap.");
  return ranges;
};

const copyJson = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

const localProject = (cfg: WidgetConfig): Project => ({
  ...cfg.connection?.project,
  id: cfg.connection?.project.id ?? "page-feedback",
  name: cfg.brand?.name || cfg.connection?.project.id || "Page feedback",
  previewUrl: capturePageUrl(),
  origins: [location.origin],
  breakpoints: parseBreakpoints(cfg.breakpoints),
});
export const Widget = ({ cfg }: { cfg: WidgetConfig }) => {
  const name = cfg.brand?.name?.trim() || "QA Studio";
  const logo = cfg.brand?.logo;
  const imageFocus = useRef("");
  const captureFocus = useRef("");
  const [flow, dispatch] = useReducer(reviewFlow, innerWidth > 480, startFlow);
  const { open, mode, edit, tray } = flow;
  const setTray = (next: Tray | ((current: Tray) => Tray)) => dispatch({ type: "tray", tray: next });
  const trayOpen = tray !== null;
  const viewedExport = tray === "drafts" ? null : tray;
  const viewedJson = viewedExport?.json ?? null;
  // Kept here because the toolbar unmounts while the widget is hidden.
  const [railFocus, setRailFocus] = useState("qa-rail-comment");
  const [project, setProject] = useState<Project | null>(null);
  const [pins, setPins] = useState(() => {
    try {
      return localStorage.getItem("qa-studio:show-pins") !== "false";
    } catch {
      return true;
    }
  });
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const noteError = (e: unknown) =>
    setError(e instanceof Error ? e.message : "The request could not finish. Your drafts are kept.");
  const [busy, setBusy] = useState(false);
  const [submittedCount, setSubmittedCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const submissionPending = useRef(false);
  const [ready, setReady] = useState(false);
  const [previewAccess, setPreviewAccess] = useState<PreviewAccess | null>(null);
  const [accessAttempt, retryAccess] = useReducer((attempt: number) => attempt + 1, 0);
  useEffect(() => {
    if (!open || !cfg.connection) return;
    let current = true;
    void cfg.connection.checkPreview().then((result) => {
      if (current) setPreviewAccess(result);
    });
    return () => { current = false; };
  }, [open, cfg.connection, accessAttempt]);
  const drafts = useDrafts({
    projectId: cfg.connection?.project.id,
    syncEnabled: Boolean(project && mode === "list"),
    onError: noteError,
    onStatus: setStatus,
    onSyncError: () => setReady(false),
  });
  const { drafts: shown, roundDrafts, removed } = drafts;
  const pageDraftIds = useMemo(() => new Set(shown.map((item) => item.id)), [shown]);
  const [width, setWidth] = useState(() => innerWidth);
  useEffect(() => {
    const resize = () => setWidth(innerWidth);
    window.addEventListener("resize", resize);
    resize();
    return () => window.removeEventListener("resize", resize);
  }, []);
  const editRef = useRef(edit);
  editRef.current = edit;
  const picker = useElementPicker({
    host: cfg.host,
    enabled: mode === "pick",
    reselecting: flow.reselecting,
    onSelect: (node, point, sameTarget, backdrop) => selectTarget(node, point, sameTarget, backdrop),
  });
  const drawing = useDrawing({
    host: cfg.host,
    enabled: mode === "draw",
    tool: flow.tool,
    edit,
    onFinish: (mark) => {
      if (mark) setStatus("Markup added");
      dispatch({ type: "drawn", mark });
      focusComment();
    },
  });
  const focusPanel = (...selectors: string[]) => {
    requestAnimationFrame(() => {
      for (const selector of selectors) {
        const target = cfg.shadow.querySelector<HTMLElement>(selector);
        if (target?.getClientRects().length && !target.closest("[inert]")) {
          target.focus();
          return;
        }
      }
    });
  };
  const focusComment = () => focusPanel("#qa-comment");
  const focusList = (item: Annotation | null) => {
    const draft = item && `[data-draft-id="${item.id}"] button`;
    focusPanel(
      ...(draft ? [draft] : []),
      `.${toolbarStyles.qaRail} button[tabindex="0"]`,
      `.${styles.launcher}`,
    );
  };
  const leaveEditor = () => {
    focusList(editRef.current);
    setError("");
    dispatch({ type: "leaveEditor" });
  };
  const togglePanel = (next: boolean) => {
    setPreviewAccess(null);
    dispatch({ type: "panel", open: next });
    focusPanel(next ? `.${toolbarStyles.qaRail} button[tabindex="0"]` : `.${styles.launcher}`);
  };

  const togglePins = () => {
    const next = !pins;
    setPins(next);
    try {
      localStorage.setItem("qa-studio:show-pins", String(next));
    } catch {
      /* Keep the choice in this tab. */
    }
  };
  useEffect(() => {
    if (!tray || !open || mode !== "list") return;
    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(cfg.host)) setTray(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
          !event.composedPath().includes(cfg.host)) return;
      event.preventDefault();
      if (event.repeat) return;
      setTray(null);
      focusPanel("#qa-rail-drafts", "#qa-rail-more");
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [cfg.host, mode, open, tray]);
  useEffect(() => {
    let next: Project;
    try {
      next = localProject(cfg);
    } catch (error) {
      // Only a bad embed config fails here, so the detail is for the site's developer.
      console.error("QA Studio could not start.", error);
      setError("Review tools couldn't load on this site. Let the site's developer know.");
      setReady(false);
      return;
    }
    try {
      setProject(next);
      const stored = drafts.load();
      setReady(true);
      if (!stored) setStatus("Browser storage is unavailable. Comments stay in this tab.");
    } catch (error) {
      noteError(error);
      setReady(false);
    }
  }, []);
  const selectTarget = (node: Element, point: Point | undefined, sameTarget: boolean, backdrop: boolean) => {
    if (!project) return;
    if (sameTarget) dispatch({ type: "sameTarget" });
    else {
      dispatch({
        type: "target",
        capture: captureTarget(node, project, point, backdrop),
        id: crypto.randomUUID(),
        now: new Date().toISOString(),
      });
    }
    focusComment();
  };

  const beginPick = () => {
    setSubmittedCount(0);
    setStatus("");
    setError("");
    dispatch({ type: "pick" });
  };

  const endInteraction = () => {
    const back = cancelReturnsToEditor(flow);
    dispatch({ type: "cancel" });
    if (back) focusComment();
    else focusPanel("#qa-rail-comment", `.${styles.launcher}`);
  };

  const reselect = () => {
    if (!edit) return;
    dispatch({ type: "reselect" });
    focusPanel("#qa-rail-comment");
  };

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.key !== "Escape" || mode === "list") return;
    event.preventDefault();
    if (event.repeat) return;

    const attachments = attachmentsMenu(cfg.shadow);
    if (attachments.isOpen) {
      attachments.close();
      focusPanel(attachments.opener);
    } else if (mode === "draw" || mode === "pick") {
      endInteraction();
    } else {
      leaveEditor();
    }
  });
  useEffect(() => {
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, []);

  const openDraft = (item: Annotation) => {
    setStatus("");
    dispatch({ type: "openDraft", draft: item });
    setError("");
    focusComment();
  };
  const saveDraft = () => {
    if (!edit || !edit.comment.trim()) {
      setError("Write a comment before saving.");
      focusComment();
      return;
    }
    if (!drafts.save(edit, project)) return;
    leaveEditor();
    setStatus("Saved locally");
  };

  const deleteDraft = (item: Annotation) => {
    const result = drafts.remove(item.id);
    if (!result) return false;
    setTray(result.hasDrafts ? "drafts" : null);
    setStatus("");
    setError("");
    focusPanel("#qa-undo-remove");
    return true;
  };

  const removeDraft = () => {
    if (!edit || !deleteDraft(edit)) return;
    dispatch({ type: "leaveEditor" });
  };

  const undoRemove = () => {
    const item = drafts.undo();
    if (!item) return;
    focusList(item);
    setError("");
    setStatus("Draft restored");
  };

  const startDrawing = (kind: DrawingTool) => {
    if (!edit) return;
    dispatch({ type: "draw", tool: kind });
    setError("");
    focusPanel("#qa-rail-comment");
  };

  const addImage = async (file?: File) => {
    if (!edit) return;
    const selected = edit;
    const node = resolve(selected.capture.selector);
    if (!file && !visible(node)) {
      setError(selected.capture.selector.endsWith(backdropSuffix)
        ? "Upload an image to attach it to a backdrop comment"
        : "This element is no longer on the page");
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
      if (editRef.current?.id === selected.id) {
        const attachments = attachmentsMenu(cfg.shadow);
        if ((file || attachments.isOpen) && image !== selected.screenshot) imageFocus.current = selected.id;
        if (!file && attachments.isOpen) {
          attachments.close();
          captureFocus.current = selected.id;
        }
        setStatus("Image attached");
      }
      dispatch({
        type: "change",
        edit: (current) =>
          current.id === selected.id
            ? {
                ...current,
                screenshot: image,
                imageFrame: file ? undefined : imageFrame,
                imageType: file ? "upload" : "capture",
              }
            : current,
      });
    } catch (e) {
      noteError(e);
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  };
  const viewFeedback = () => {
    if (!project || !ready) return;
    setError("");
    setStatus("");
    try {
      setTray({ json: drafts.prepareExport(project) });
    } catch (error) {
      noteError(error);
    }
  };
  const copyFeedback = async () => {
    if (!project || !ready) return;
    setError("");
    setStatus("");
    try {
      const text = viewedJson ?? drafts.prepareExport(project);
      if (await copyJson(text)) {
        setStatus("JSON copied.");
        if (viewedExport?.copyFailed) {
          setTray((current) => current === viewedExport ? { json: text } : current);
        }
      } else {
        setTray((current) => current && (current === "drafts" || current === viewedExport)
          ? { json: text, copyFailed: true }
          : current);
        if (viewedExport) focusPanel("#qa-json");
      }
    } catch (error) {
      noteError(error);
    }
  };
  const submitFeedback = async () => {
    if (!cfg.connection || !project || !ready || submissionPending.current) return;
    submissionPending.current = true;
    setSubmitting(true);
    setError("");
    setStatus("");
    try {
      const batch = drafts.prepareSubmission(project);
      const keepUnsavedComments = () => {
        if (!drafts.isPersisted()) {
          throw new Error("These comments aren’t saved in this browser, so leaving to sign in would lose them. Copy JSON to keep them.");
        }
      };
      const result = await cfg.connection.send(batch, keepUnsavedComments);
      if (result !== "left") {
        const { completed, retryableImages, unconfirmedImages } = result;
        try {
          if (completed.length) drafts.finishRound(completed);
          const unconfirmed = unconfirmedImages ? `QA Studio couldn’t confirm ${unconfirmedImages} ${unconfirmedImages === 1 ? "image" : "images"}.` : "";
          if (retryableImages) {
            const failed = retryableImages === 1 ? "1 image" : `${retryableImages} images`;
            setError([`The comments were sent, but ${failed} didn’t upload. Submit again to retry.`, unconfirmed].filter(Boolean).join(" "));
            return;
          }
          if (unconfirmed) setError(unconfirmed);
        } catch {
          setError("QA was submitted, but local drafts could not be cleared. Check them before submitting again.");
        }
        if (retryableImages) return;
        setSubmittedCount(completed.length);
        focusPanel("#qa-round-receipt");
      }
    } catch (error) {
      noteError(error);
    } finally {
      submissionPending.current = false;
      setSubmitting(false);
    }
  };
  const sendAfterSignIn = useEffectEvent(() => {
    dispatch({ type: "panel", open: true });
    setTray("drafts");
    void submitFeedback();
  });
  useEffect(() => {
    if (!ready || !cfg.connection) return;
    let current = true;
    void cfg.connection.returnedFromSignIn().then((result) => {
      if (!current) return;
      if (result === "signed-in") sendAfterSignIn();
      else if (result === "failed") {
        dispatch({ type: "panel", open: true });
        setError("Sign-in didn’t finish. Submit QA to try again.");
      }
    });
    return () => {
      current = false;
    };
  }, [ready, cfg.connection]);
  useLayoutEffect(() => {
    if (viewedJson) cfg.shadow.getElementById("qa-json")?.focus();
  }, [cfg.shadow, viewedJson]);

  useLayoutEffect(() => {
    if (!captureFocus.current) return;
    const id = captureFocus.current;
    captureFocus.current = "";
    if (edit?.id === id) cfg.shadow.getElementById("qa-image-preview")?.focus();
  }, [cfg.shadow, edit]);

  const bp = project ? breakpointAt(project, width) : null;
  const picking = mode === "pick";
  const dockedList = mode === "list";
  const canExport = Boolean(project && ready && !busy);
  const canComment = canExport && (!cfg.connection || previewAccess?.status === "connected");
  useToolbarShortcuts(
    dockedList && !busy,
    () => togglePanel(!open),
    open && canComment ? () => {
      closeMoreTools(cfg.shadow);
      beginPick();
      focusPanel("#qa-rail-comment");
    } : undefined,
  );
  const draftCount = roundDrafts.length;
  const scrollToAttachedImage = (node: Element) => {
    if (!edit || imageFocus.current !== edit.id) return;
    imageFocus.current = "";
    node.scrollIntoView({ block: "center", behavior: "instant" });
  };
  const railNotice = !trayOpen ? error : "";
  const branchUrl = previewAccess?.status === "unsupported" ? previewAccess.branchUrl : undefined;
  const previewError = previewAccess?.status === "unsupported"
    ? "This preview isn’t connected to QA Studio." + (branchUrl ? "" : " Ask for the branch preview link.")
    : previewAccess?.status === "unreachable" ? "Couldn’t check the preview connection." : "";
  const previewNotice = cfg.connection && previewAccess?.status !== "connected" && (
    <div className={`${styles.panelStatus} ${styles.previewNotice}${previewError ? ` ${styles.hasError}` : ""}`}>
      {!previewAccess && <p>Checking preview connection…</p>}
      <div aria-live="polite">{previewError && <p>{previewError}</p>}</div>
      {branchUrl && <a className={styles.buttonLike} href={branchUrl} target="_blank" rel="noreferrer">Open branch preview</a>}
      {previewAccess?.status === "unreachable" && (
        <button type="button" onClick={() => {
          focusPanel("#qa-rail-more");
          setPreviewAccess(null);
          retryAccess();
        }}>Retry connection check</button>
      )}
    </div>
  );
  const undoNotice = removed && (
    <div className={styles.undoRemove}>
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
  return (
    <>
      <PageOverlay
        mode={mode}
        width={width}
        breakpoint={bp}
        drafts={roundDrafts}
        pageDraftIds={pageDraftIds}
        pins={pins}
        hover={picker.hover}
        edit={edit}
        onOpenDraft={openDraft}
        {...drawing}
      />
      {open && (
        <aside aria-label={name}>
          <ReviewToolbar
            name={name}
            dashboardUrl={cfg.dashboardUrl}
            interacting={picking || mode === "draw"}
            editing={mode === "edit"}
            onCancel={endInteraction}
            activeId={railFocus}
            onFocus={setRailFocus}
            canComment={canComment}
            canViewJson={canExport}
            draftCount={draftCount}
            trayOpen={dockedList && tray === "drafts"}
            busy={busy}
            pins={pins}
            onComment={beginPick}
            onDrafts={(show) => {
              setSubmittedCount(0);
              setTray(show ? "drafts" : null);
              if (show) focusPanel("#qa-drafts-panel");
            }}
            onViewJson={viewFeedback}
            onTogglePins={togglePins}
            onHide={() => togglePanel(false)}
          />
          {dockedList && !trayOpen && (previewNotice || undoNotice || railNotice) && (
            <div className={styles.railStatus} data-motion="status">
              {previewNotice}
              {undoNotice}
              {railNotice && (
                <div className={`${styles.panelStatus} ${styles.hasError}`}>
                  <p role="alert">{railNotice}</p>
                </div>
              )}
            </div>
          )}
          {(dockedList || mode === "edit") && (
            <ReviewPanel
              dockedList={dockedList}
              trayOpen={trayOpen}
              loaded={Boolean(project)}
              drafts={roundDrafts}
              pageDraftIds={pageDraftIds}
              viewedJson={dockedList ? viewedJson : null}
              onBackToDrafts={() => {
                setTray("drafts");
                setError("");
                setStatus("");
                focusPanel("#qa-drafts-panel");
              }}
              canCopy={canExport && draftCount > 0}
              canSend={canComment && draftCount > 0}
              previewNotice={dockedList && tray === "drafts" ? previewNotice : null}
              onCopy={() => void copyFeedback()}
              onSubmit={cfg.connection && (() => void submitFeedback())}
              submitting={submitting}
              submittedCount={submittedCount}
              undoNotice={undoNotice}
              editor={edit && mode === "edit" ? {
                edit,
                breakpoint: bp,
                width,
                busy,
                setEdit: (item) => dispatch({ type: "change", edit: () => item }),
                startDrawing,
                addImage,
                onImageLoad: scrollToAttachedImage,
                saveDraft,
              } : null}
              savedComment={Boolean(edit && pageDraftIds.has(edit.id))}
              error={error || (dockedList && viewedExport?.copyFailed
                ? "Couldn’t copy automatically. Copy the selected text."
                : "")}
              status={status}
              openDraft={openDraft}
              deleteDraft={deleteDraft}
              reselect={reselect}
              removeDraft={removeDraft}
              leaveEditor={leaveEditor}
            />
          )}
        </aside>
      )}
      {!open && !picking && mode !== "draw" && (
        <button
          className={`${styles.primary} ${styles.launcher}`}
          disabled={busy}
          aria-label={`Open ${name}`}
          aria-keyshortcuts={mode === "list" ? toolbarShortcut : undefined}
          data-motion="dock"
          onClick={() => togglePanel(true)}
        >
          {logo ? <img src={logo} alt="" /> : <MessageSquareText size={16} aria-hidden="true" />}
          <span className={styles.launcherName}>
            {cfg.brand?.name?.trim() || "QA"}
          </span>
          {draftCount > 0 && (
            <span className={styles.launcherCount}>{draftCount}</span>
          )}
        </button>
      )}
    </>
  );
};
