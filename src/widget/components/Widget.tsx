import styles from "./Widget.module.scss";
import toolbarStyles from "./ReviewToolbar.module.scss";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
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
} from "../model";
import {
  capturePageUrl,
  captureTarget,
  imageFile,
  resolve,
  snapshotImage,
  visible,
} from "../capture";
import { PageOverlay, usePageView, type ReviewMode } from "./PageOverlay";
import { ReviewPanel } from "./ReviewPanel";
import { ReviewToolbar, toolbarShortcut, usePopoverRef, useToolbarShortcuts } from "./ReviewToolbar";
import { useDrawing } from "../useDrawing";
import { useElementPicker } from "../useElementPicker";
import { copyJson, useDrafts } from "../drafts";
import type { ProjectConnection } from "../project-connection";

export type WidgetConfig = {
  /** Set when the script tag names a project. Without it the widget only copies JSON. */
  connection?: ProjectConnection;
  brand?: { name?: string; logo?: string; accent?: string };
  breakpoints: Project["breakpoints"];
  host: HTMLElement;
  shadow: ShadowRoot;
};

const clone = <T,>(value: T): T => structuredClone(value);
const parseBreakpoints = (value: unknown) => {
  if (!Array.isArray(value) || value.length !== 3)
    throw new Error("This preview needs three configured breakpoint ranges.");
  const ranges = value.map((range) => breakpointSchema.parse(range));
  if (!validBreakpointRanges(ranges))
    throw new Error("This preview's breakpoint ranges overlap or leave a gap.");
  return ranges;
};

const localProject = (cfg: WidgetConfig): Project => ({
  pr: cfg.connection?.project.pr,
  branch: cfg.connection?.project.branch,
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
  const [tray, setTray] = useState<"drafts" | { json: string; copyFailed?: boolean } | null>(null);
  const trayOpen = tray !== null;
  const viewedExport = tray === "drafts" ? null : tray;
  const viewedJson = viewedExport?.json ?? null;
  const { setPopover: watchAttachments } = usePopoverRef();
  const nativeAttachments = typeof cfg.host.showPopover === "function";
  const [railFocus, setRailFocus] = useState("qa-rail-comment");
  const [project, setProject] = useState<Project | null>(null);
  const [edit, setEdit] = useState<Annotation | null>(null);
  const [mode, setMode] = useState<ReviewMode>("list");
  const [open, setOpen] = useState(innerWidth > 480);
  const [pins, setPins] = useState(() => {
    try {
      return localStorage.getItem("qa-studio:show-pins") !== "false";
    } catch {
      return true;
    }
  });
  const [attachId, setAttachId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [submittedCount, setSubmittedCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const submissionPending = useRef(false);
  const [ready, setReady] = useState(false);
  const drafts = useDrafts({
    projectId: cfg.connection?.project.id,
    syncEnabled: Boolean(project && mode === "list"),
    onError: noteError,
    onStatus: setStatus,
    onSyncError: () => setReady(false),
  });
  const { drafts: shown, roundDrafts, removed } = drafts;
  const view = usePageView(shown, edit);
  const pageDraftIds = new Set(shown.map((item) => item.id));
  const editRef = useRef(edit);
  editRef.current = edit;
  const picker = useElementPicker({
    host: cfg.host,
    enabled: mode === "pick",
    onSelect: (node, point, sameTarget) => selectTarget(node, point, sameTarget),
  });
  const drawing = useDrawing({
    host: cfg.host,
    enabled: mode === "draw",
    edit,
    onFinish: (mark) => {
      if (mark) {
        setEdit((old) => (old ? { ...old, marks: [...old.marks, mark] } : old));
        setStatus("Markup added");
      }
      setMode("edit");
      focusComment();
    },
  });
  function noteError(e: unknown) {
    setError(
      e instanceof Error
        ? e.message
        : "The request could not finish. Your drafts are kept.",
    );
  }
  const focusPanel = useCallback((...selectors: string[]) => {
    requestAnimationFrame(() => {
      for (const selector of selectors) {
        const target = cfg.shadow.querySelector<HTMLElement>(selector);
        if (target?.getClientRects().length && !target.closest("[inert]")) {
          target.focus();
          return;
        }
      }
    });
  }, []);
  function focusList(item: Annotation | null) {
    const draft = item && `[data-draft-id="${item.id}"] button`;
    focusPanel(
      ...(draft ? [draft] : []),
      `.${toolbarStyles.qaRail} button[tabindex="0"]`,
      `.${styles.launcher}`,
    );
  }
  function leaveEditor() {
    focusList(editRef.current);
    setError("");
    setEdit(null);
    setMode("list");
  }
  const togglePanel = (next: boolean) => {
    setOpen(next);
    setTray(null);
    focusPanel(next ? `.${toolbarStyles.qaRail} button[tabindex="0"]` : `.${styles.launcher}`);
  };

  function togglePins() {
    const next = !pins;
    setPins(next);
    try {
      localStorage.setItem("qa-studio:show-pins", String(next));
    } catch {
      /* Keep the choice in this tab. */
    }
  }
  useEffect(() => {
    if (!tray || !open || mode !== "list") return;
    function outside(event: PointerEvent) {
      if (!event.composedPath().includes(cfg.host)) setTray(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
          !event.composedPath().includes(cfg.host)) return;
      event.preventDefault();
      if (event.repeat) return;
      setTray(null);
      focusPanel("#qa-rail-drafts", "#qa-rail-more");
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [cfg.host, mode, open, tray]);
  function focusComment() {
    requestAnimationFrame(() => {
      cfg.shadow.getElementById("qa-comment")?.focus();
    });
  }
  const load = () => {
    setError("");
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
  };
  useEffect(() => {
    load();
  }, []);
  const selectTarget = (node: Element, point: Point | undefined, sameTarget: boolean) => {
    if (!project) return;
    if (sameTarget) {
      setMode("edit");
      focusComment();
      return;
    }
    const previous = edit;
    const capture = captureTarget(node, project, point);
    setEdit({
      id: previous?.id || crypto.randomUUID(),
      comment: previous?.comment || "",
      priority: previous?.priority || "medium",
      repeatAsk: previous?.repeatAsk,
      capture,
      targets: previous?.targets ?? { breakpoints: [capture.breakpoint.id] },
      video: previous?.video,
      marks: [],
      screenshot: null,
      createdAt: previous?.createdAt || new Date().toISOString(),
    });
    setOpen(true);
    setMode("edit");
    focusComment();
  };

  const beginPick = () => {
    setSubmittedCount(0);
    picker.cancel();
    setTray(null);
    setStatus("");
    setError("");
    setEdit(null);
    setMode("pick");
    setOpen(true);
  };

  const endInteraction = () => {
    const wasReselecting = picker.cancel();
    const back = mode === "draw" || (wasReselecting && Boolean(edit));
    drawing.cancel();
    setMode(back ? "edit" : "list");
    if (back) focusComment();
    else focusPanel("#qa-rail-comment", `.${styles.launcher}`);
  };

  const reselect = () => {
    if (!edit) return;
    picker.reselect(edit.capture.selector);
    setMode("pick");
    focusPanel("#qa-rail-comment");
  };

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.key !== "Escape" || mode === "list") return;
    event.preventDefault();
    if (event.repeat) return;

    const attachments = cfg.shadow.getElementById("qa-attachments");
    const nativeOpen = attachments?.hasAttribute("popover") && attachments.matches(":popover-open");
    const fallbackOpen = attachments && !attachments.hasAttribute("popover") && !attachments.hidden;
    if (nativeOpen || fallbackOpen) {
      if (nativeOpen) attachments?.hidePopover();
      else setAttachId(null);
      focusPanel('[aria-controls="qa-attachments"]');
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

  function openDraft(item: Annotation) {
    setAttachId(null);
    setStatus("");
    setEdit(clone(item));
    setMode("edit");
    setError("");
    setOpen(true);
    focusComment();
  }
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
    setEdit(null);
    setMode("list");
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
    drawing.start(kind);
    setMode("draw");
    setError("");
    focusPanel("#qa-rail-comment");
  };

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
        const attachments = cfg.shadow.getElementById("qa-attachments");
        const attachmentsOpen = attachments && (nativeAttachments
          ? attachments.matches(":popover-open")
          : !attachments.hidden);
        if ((file || attachmentsOpen) && image !== selected.screenshot) imageFocus.current = selected.id;
        if (!file && attachmentsOpen) {
          if (nativeAttachments) attachments.hidePopover();
          else setAttachId(null);
          captureFocus.current = selected.id;
        }
        setStatus("Image attached");
      }
      setEdit((current) =>
        current?.id === selected.id
          ? {
              ...current,
              screenshot: image,
              imageFrame: file ? undefined : imageFrame,
              imageType: file ? "upload" : "capture",
            }
          : current,
      );
    } catch (e) {
      noteError(e);
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  }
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
      if ((await cfg.connection.send(batch)) === "sent") {
        setSubmittedCount(batch.annotations.length);
        try {
          drafts.finishRound(batch.annotations);
        } catch {
          setError("QA was submitted, but local drafts could not be cleared. Check them before submitting again.");
        }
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
    setOpen(true);
    setTray("drafts");
    void submitFeedback();
  });
  useEffect(() => {
    if (!ready || !cfg.connection) return;
    let current = true;
    void cfg.connection.returnedToSend().then((returned) => {
      if (current && returned) sendAfterSignIn();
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

  const bp = project ? breakpointAt(project, view.width) : null;
  const picking = mode === "pick";
  const dockedList = mode === "list";
  const canComment = Boolean(project && ready && !busy);
  useToolbarShortcuts(
    dockedList && !busy,
    () => togglePanel(!open),
    open && canComment ? () => {
      cfg.shadow.getElementById("qa-more-tools")?.hidePopover();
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
  const undoNotice = removed && (
    <div className={styles.undoRemove} data-motion="item">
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
        view={view}
        breakpoint={bp}
        drafts={roundDrafts}
        pageDraftIds={pageDraftIds}
        pins={pins}
        hover={picker.hover}
        edit={edit}
        onOpenDraft={openDraft}
        {...drawing.overlay}
      />
      {open && (
        <aside aria-label={name}>
          <ReviewToolbar
            name={name}
            interacting={picking || mode === "draw"}
            editing={mode === "edit"}
            onCancel={endInteraction}
            activeId={railFocus}
            onFocus={setRailFocus}
            canComment={canComment}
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
          {dockedList && !trayOpen && (undoNotice || railNotice) && (
            <div className={styles.railStatus} data-motion="surface">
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
              canCopy={canComment && draftCount > 0}
              onCopy={() => void copyFeedback()}
              onSubmit={cfg.connection && (() => void submitFeedback())}
              canSubmit={canComment && draftCount > 0}
              submitting={submitting}
              submittedCount={submittedCount}
              undoNotice={undoNotice}
              editor={edit && mode === "edit" ? {
                edit,
                breakpoint: bp,
                width: view.width,
                busy,
                nativeAttachments,
                attachId,
                watchAttachments,
                setAttachId,
                setEdit,
                startDrawing,
                addImage,
                onImageLoad: scrollToAttachedImage,
                saveDraft,
              } : null}
              savedComment={Boolean(edit && shown.some((item) => item.id === edit.id))}
              busy={busy}
              error={error || (dockedList && viewedExport?.copyFailed
                ? "Couldn’t copy automatically. Copy the selected text."
                : "")}
              status={status}
              onRetry={() => void load()}
              openDraft={openDraft}
              deleteDraft={deleteDraft}
              reselect={reselect}
              removeDraft={removeDraft}
              leaveEditor={leaveEditor}
            />
          )}
        </aside>
      )}
      {(!open) && !picking && mode !== "draw" && (
        <button
          className={`${styles.primary} ${styles.launcher}`}
          disabled={busy}
          aria-label={`Open ${name}`}
          aria-expanded={open}
          aria-keyshortcuts={mode === "list" ? toolbarShortcut : undefined}
          data-motion="surface"
          data-motion-key="dock"
          onClick={() => togglePanel(!open)}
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
