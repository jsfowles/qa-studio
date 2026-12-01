import styles from "./ReviewPanel.module.scss";
import sharedStyles from "./Widget.module.scss";
import type { ReactNode } from "react";
import { CircleCheck, Copy, MousePointer2, Pencil, Trash2 } from "lucide-react";
import { captureLabel } from "@/widget/capture";
import { CommentEditor, type CommentEditorProps } from "./CommentEditor";
import { priorityNames, targetLabel, type Annotation } from "@/widget/model";

type ReviewPanelProps = {
  dockedList: boolean;
  trayOpen: boolean;
  loaded: boolean;
  drafts: Annotation[];
  pageDraftIds: ReadonlySet<string>;
  viewedJson: string | null;
  onBackToDrafts: () => void;
  canCopy: boolean;
  onCopy: () => void;
  onSubmit?: () => void;
  canSubmit: boolean;
  submitting: boolean;
  submittedCount: number;
  undoNotice: ReactNode;
  editor: CommentEditorProps | null;
  savedComment: boolean;
  busy: boolean;
  error: string;
  status: string;
  onRetry: () => void;
  openDraft: (item: Annotation) => void;
  deleteDraft: (item: Annotation) => void;
  reselect: () => void;
  removeDraft: () => void;
  leaveEditor: () => void;
};

export const ReviewPanel = ({
  dockedList,
  trayOpen,
  loaded,
  drafts,
  pageDraftIds,
  viewedJson,
  onBackToDrafts,
  canCopy,
  onCopy,
  onSubmit,
  canSubmit,
  submitting,
  submittedCount,
  undoNotice,
  editor,
  savedComment,
  busy,
  error,
  status,
  onRetry,
  openDraft,
  deleteDraft,
  reselect,
  removeDraft,
  leaveEditor,
}: ReviewPanelProps) => {
  const panelNotice = error || status;

  if (dockedList && trayOpen && submittedCount && !viewedJson) {
    return (
      <section id="qa-round-receipt" tabIndex={-1} aria-label="Round submitted"
        className={`${styles.panel} ${styles.draftsTray} ${styles.receipt}`}>
        <CircleCheck aria-hidden="true" size={24} />
        <div role="status">
          <h2>Round submitted</h2>
          <p>{submittedCount} {submittedCount === 1 ? "comment" : "comments"} sent to QA Studio.</p>
          <p>Your next comment starts a new round.</p>
        </div>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  }

  if (viewedJson) {
    return (
      <section
        className={`${styles.panel} ${styles.draftsTray}`}
        aria-label="JSON export"
        data-motion="surface"
        data-motion-key="panel"
      >
        <header className={styles.panelHead}>
          <h2>JSON export</h2>
          <button type="button" onClick={onBackToDrafts}>Back to drafts</button>
        </header>
        <div className={styles.panelBody}>
          <textarea
            id="qa-json"
            className={styles.report}
            aria-label="JSON"
            readOnly
            value={viewedJson}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
        <footer className={styles.editActions} data-motion="item">
          <button type="button" className={sharedStyles.primary} onClick={onCopy}>
            <Copy size={16} aria-hidden="true" />
            Copy JSON
          </button>
        </footer>
        {panelNotice && (
          <div
            className={error ? `${sharedStyles.panelStatus} ${sharedStyles.hasError}` : sharedStyles.panelStatus}
            data-motion="item"
          >
            <p role={error ? "alert" : "status"}>{panelNotice}</p>
          </div>
        )}
      </section>
    );
  }

  return (
    <div
      // Separate elements, so the one being left keeps its contents while it fades out.
      key={dockedList ? "drafts" : "comment"}
      className={dockedList ? `${styles.panel} ${styles.draftsTray}` : `${styles.panel} ${styles.panelEdit}`}
      id={dockedList ? "qa-drafts-panel" : "qa-comment-panel"}
      tabIndex={dockedList ? -1 : undefined}
      hidden={dockedList && !trayOpen}
      role={dockedList ? "region" : undefined}
      aria-label={dockedList ? "Drafts" : undefined}
      data-motion="surface"
      data-motion-key="panel"
    >
      {editor ? (
        <header className={styles.panelHead} data-motion="item">
          <h2>{savedComment ? "Edit comment" : "Add comment"}</h2>
          <button type="button" className={styles.back} onClick={reselect}>
            <MousePointer2 size={16} aria-hidden="true" />
            Reselect
          </button>
        </header>
      ) : (
        <header className={styles.panelHead} data-motion="item">
          <h2>Drafts {loaded && <span>{drafts.length}</span>}</h2>
          <button
            type="button"
            className={sharedStyles.iconButton}
            disabled={!canCopy}
            aria-label="Copy JSON"
            title="Copy JSON"
            onClick={onCopy}
          >
            <Copy size={16} aria-hidden="true" />
          </button>
        </header>
      )}
      <div className={styles.panelBody}>
        {!loaded && (
          <div className={styles.empty}>
            <p>Loading review tools…</p>
            {error && <button onClick={onRetry}>Retry settings</button>}
          </div>
        )}
        {loaded && dockedList && (
          <>
            {undoNotice}
            <ol className={styles.draftList}>
              {drafts.map((item, i) => {
                const onPage = pageDraftIds.has(item.id);
                return (
                  <li key={item.id} data-draft-id={item.id} data-motion="item">
                    <span
                      className={`${styles.number} ${sharedStyles[`priority_${item.priority}`]}`}
                      role="img"
                      title={`${priorityNames[item.priority]} priority`}
                      aria-label={`Comment ${i + 1}, ${priorityNames[item.priority]} priority`}
                    >
                      {i + 1}
                    </span>
                    <div className={styles.draftText}>
                      <p>{item.comment}</p>
                      <div className={styles.draftPath}>{item.capture.path}</div>
                      <p className={styles.draftWhere}>{captureLabel(item)} · {targetLabel(item)}</p>
                    </div>
                    {onPage && <span className={styles.draftActions}>
                      <button
                        type="button"
                        aria-label={`Edit comment ${i + 1}`}
                        title={`Edit comment ${i + 1}`}
                        onClick={() => openDraft(item)}
                      >
                        <Pencil size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete comment ${i + 1}`}
                        title={`Delete comment ${i + 1}`}
                        onClick={() => deleteDraft(item)}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </span>}
                  </li>
                );
              })}
            </ol>
          </>
        )}
        {editor && <CommentEditor {...editor} />}
      </div>
      {loaded && dockedList && onSubmit && (
        <footer className={styles.editActions} data-motion="item">
          <button
            className={sharedStyles.primary}
            type="button"
            disabled={!canSubmit || submitting}
            onClick={onSubmit}
          >
            {submitting ? "Submitting…" : "Submit QA"}
          </button>
        </footer>
      )}
      {editor && (
        <footer className={styles.editActions} data-motion="item">
          {savedComment && (
            <button
              type="button"
              className={styles.removeComment}
              aria-label="Remove comment"
              onClick={removeDraft}
            >
              Remove
            </button>
          )}
          <button type="button" className={styles.cancelEdit} disabled={busy} onClick={leaveEditor} aria-keyshortcuts="Escape">
            Cancel <kbd aria-hidden="true">Esc</kbd>
          </button>
          <button
            className={sharedStyles.primary}
            type="submit"
            form="qa-comment-form"
            aria-keyshortcuts="Meta+Enter Control+Enter"
            title="Save comment (Cmd or Ctrl + Enter)"
            disabled={busy}
          >
            Save comment
          </button>
        </footer>
      )}
      {panelNotice && (!dockedList || trayOpen) && (
        <footer
          className={error ? `${sharedStyles.panelStatus} ${sharedStyles.hasError}` : sharedStyles.panelStatus}
          data-motion="item"
        >
          <p role={error ? "alert" : "status"}>{panelNotice}</p>
        </footer>
      )}
    </div>
  );
};
