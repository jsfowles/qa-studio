import styles from "./ReviewPanel.module.scss";
import sharedStyles from "./Widget.module.scss";
import type { ReactNode } from "react";
import { Copy, MousePointer2 } from "lucide-react";
import { captureLabel } from "../capture";
import { CommentEditor, type CommentEditorProps } from "./CommentEditor";
import { priorityNames, targetLabel, type Annotation, type Breakpoint } from "../model";

type ReviewPanelProps = {
  name: string;
  logo?: string;
  dockedList: boolean;
  trayOpen: boolean;
  loaded: boolean;
  breakpoint: Breakpoint | null;
  width: number;
  drafts: Annotation[];
  otherCount: number;
  viewedJson: string | null;
  onBackToDrafts: () => void;
  canCopy: boolean;
  onCopy: () => void;
  onSubmit?: () => void;
  canSubmit: boolean;
  submitting: boolean;
  undoNotice: ReactNode;
  editor: CommentEditorProps | null;
  savedComment: boolean;
  busy: boolean;
  error: string;
  status: string;
  onRetry: () => void;
  openDraft: (item: Annotation) => void;
  reselect: () => void;
  removeDraft: () => void;
  leaveEditor: () => void;
};

export const ReviewPanel = ({
  name,
  logo,
  dockedList,
  trayOpen,
  loaded,
  breakpoint,
  width,
  drafts,
  otherCount,
  viewedJson,
  onBackToDrafts,
  canCopy,
  onCopy,
  onSubmit,
  canSubmit,
  submitting,
  undoNotice,
  editor,
  savedComment,
  busy,
  error,
  status,
  onRetry,
  openDraft,
  reselect,
  removeDraft,
  leaveEditor,
}: ReviewPanelProps) => {
  const panelNotice = error || status;

  if (viewedJson) {
    return (
      <section className={`${styles.panel} ${styles.draftsTray}`} aria-label="JSON export">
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
        <footer className={styles.editActions}>
          <button type="button" className={sharedStyles.primary} onClick={onCopy}>
            <Copy size={16} aria-hidden="true" />
            Copy JSON
          </button>
        </footer>
        {panelNotice && (
          <div className={error ? `${sharedStyles.panelStatus} ${sharedStyles.hasError}` : sharedStyles.panelStatus}>
            <p role={error ? "alert" : "status"}>{panelNotice}</p>
          </div>
        )}
      </section>
    );
  }

  return (
    <div
      className={dockedList ? `${styles.panel} ${styles.draftsTray}` : `${styles.panel} ${styles.panelEdit}`}
      id={dockedList ? "qa-drafts-panel" : "qa-comment-panel"}
      tabIndex={dockedList ? -1 : undefined}
      hidden={dockedList && !trayOpen}
      role={dockedList ? "region" : undefined}
      aria-label={dockedList ? "Drafts" : undefined}
    >
      {editor ? (
        <header className={styles.panelHead}>
          <h2>{savedComment ? "Edit comment" : "Add comment"}</h2>
          <button type="button" className={styles.back} onClick={reselect}>
            <MousePointer2 size={16} aria-hidden="true" />
            Reselect
          </button>
        </header>
      ) : (
        <>
          <header className={styles.panelHead}>
            <div>
              <span className={styles.brand}>
                {logo && <img src={logo} alt="" />}
                <span>{name}</span>
              </span>
            </div>
            {dockedList && breakpoint && (
              <span className={styles.trayViewport}>{breakpoint.label} {width}px</span>
            )}
          </header>
        </>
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
            <div className={styles.sectionHead}>
              <h2>Drafts <span>{drafts.length}</span></h2>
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
            </div>
            {undoNotice}
            <ol className={styles.draftList}>
              {drafts.map((item, i) => (
                <li key={item.id} data-draft-id={item.id}>
                  <div className={styles.itemTitle}>
                    <span
                      className={`${styles.number} ${sharedStyles[`priority_${item.priority}`]}`}
                      role="img"
                      title={`${priorityNames[item.priority]} priority`}
                      aria-label={`Comment ${i + 1}, ${priorityNames[item.priority]} priority`}
                    >
                      {i + 1}
                    </span>
                    <strong>{captureLabel(item)}</strong>
                    <span className={styles.meta}>{targetLabel(item)}</span>
                  </div>
                  <p className={styles.commentText}>{item.comment}</p>
                  <button type="button" onClick={() => openDraft(item)}>Edit</button>
                </li>
              ))}
            </ol>
            {otherCount > 0 && <p className={styles.note}>{otherCount} on other pages</p>}
          </>
        )}
        {editor && <CommentEditor {...editor} />}
      </div>
      {loaded && dockedList && onSubmit && (
        <footer className={styles.editActions}>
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
        <footer className={styles.editActions}>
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
        <footer className={error ? `${sharedStyles.panelStatus} ${sharedStyles.hasError}` : sharedStyles.panelStatus}>
          <p role={error ? "alert" : "status"}>{panelNotice}</p>
        </footer>
      )}
    </div>
  );
};
