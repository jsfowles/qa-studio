import styles from "./ReviewToolbar.module.scss";
import sharedStyles from "./Widget.module.scss";
import { useCallback, useEffect, useEffectEvent, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Ellipsis, List, MessageSquareText, MousePointer2 } from "lucide-react";

// Command-period on Apple devices, Control-period elsewhere.
const apple = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const toolbarShortcut = apple ? "Meta+." : "Control+.";
export const toolbarShortcutLabel = apple ? "⌘." : "Ctrl+.";
const commentShortcut = "C";
const enabledControls = ":scope > button:not(:disabled)";

const moveControlFocus = (
  event: ReactKeyboardEvent<HTMLElement>,
  previous: string,
  next: string,
) => {
  const { key, currentTarget } = event;
  if (![previous, next, "Home", "End"].includes(key)) return;
  const controls = Array.from(currentTarget.querySelectorAll<HTMLElement>(enabledControls));
  const index = controls.findIndex((control) => control === event.target);
  if (index < 0) return;
  event.preventDefault();
  const to = key === "Home" ? 0 : key === "End" ? controls.length - 1 :
    (controls.length + index + (key === next ? 1 : -1)) % controls.length;
  controls[to]?.focus();
};

export const usePopoverRef = (sync?: (menu: HTMLDivElement, shown: boolean) => void) => {
  const current = useRef<HTMLDivElement | null>(null);
  const toggle = useCallback((event: Event) => {
    const menu = event.currentTarget as HTMLDivElement;
    const shown = menu.matches(":popover-open");
    menu.toggleAttribute("inert", !shown);
    sync?.(menu, shown);
  }, [sync]);
  const setPopover = useCallback((menu: HTMLDivElement | null) => {
    current.current?.removeEventListener("toggle", toggle);
    current.current = menu;
    menu?.addEventListener("toggle", toggle);
  }, [toggle]);
  return { popover: current, setPopover };
};

export const useToolbarShortcuts = (
  enabled: boolean,
  onToggle: () => void,
  onComment?: () => void,
) => {
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;

    const key = event.key.toLowerCase();
    const command = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    // The physical key is a fallback for layouts where it types a symbol. On Dvorak it types "v", so Cmd+V stays paste.
    const toggle = command && (key === "." || (event.code === "Period" && !/^\p{L}$/u.test(event.key)));
    const comment = !event.ctrlKey && !event.metaKey && key === commentShortcut.toLowerCase();
    const action = toggle ? onToggle : comment ? onComment : undefined;
    if (!action) return;

    const editing = document.designMode === "on" || event.composedPath().some((node) =>
      node instanceof Element &&
      (node.matches("input, textarea, select, [role='textbox'], [role='searchbox'], [role='combobox'], [role='spinbutton']") ||
        (node instanceof HTMLElement && node.isContentEditable))
    );
    if (editing) return;
    event.preventDefault();
    action();
  });

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => handleShortcut(event);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
};

type ReviewToolbarProps = {
  name: string;
  activeId: string;
  onFocus: (id: string) => void;
  canComment: boolean;
  draftCount: number;
  trayOpen: boolean;
  busy: boolean;
  pins: boolean;
  /** Picking or drawing: the Comment button becomes Cancel and the rest of the rail locks. */
  interacting: boolean;
  editing: boolean;
  onCancel: () => void;
  onComment: () => void;
  onDrafts: (show: boolean) => void;
  onTogglePins: () => void;
  onViewJson: () => void;
  onHide: () => void;
};

export const ReviewToolbar = ({
  name, activeId, onFocus, canComment, draftCount, trayOpen, busy, pins, interacting, editing,
  onCancel, onComment, onDrafts, onTogglePins, onViewJson, onHide,
}: ReviewToolbarProps) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const syncMore = useCallback((popover: HTMLDivElement, shown: boolean) => {
    setMoreOpen(shown);
    if (!shown) return;
    requestAnimationFrame(() => {
      if (popover.matches(":popover-open:not(:focus-within)")) {
        popover.querySelector<HTMLElement>(enabledControls)?.focus();
      }
    });
  }, []);
  const { popover: menu, setPopover } = usePopoverRef(syncMore);
  const closeMore = (popover: HTMLElement, restoreFocus = true) => {
    popover.hidePopover();
    setMoreOpen(false);
    if (!restoreFocus) return;
    requestAnimationFrame(() => {
      if (moreButton.current?.getAttribute("aria-expanded") === "false") moreButton.current.focus();
    });
  };
  const hasDrafts = draftCount > 0;
  const fallbackRail = hasDrafts ? "qa-rail-drafts" : canComment ? "qa-rail-comment" : "qa-rail-more";
  const activeRail = interacting ? "qa-rail-comment" :
    (activeId === "qa-rail-comment" && !canComment) ||
    (activeId === "qa-rail-drafts" && !hasDrafts)
      ? fallbackRail
      : activeId;

  return (
    <>
      <div
        role="toolbar"
        inert={editing}
        aria-label={`${name} toolbar`}
        className={styles.qaRail}
        data-motion="surface"
        data-motion-key="dock"
        onFocus={(event) => onFocus((event.target as HTMLElement).id)}
        onKeyDown={(event) => {
          const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
          moveControlFocus(event, rtl ? "ArrowRight" : "ArrowLeft", rtl ? "ArrowLeft" : "ArrowRight");
        }}
      >
        <button
          id="qa-rail-comment"
          type="button"
          className={interacting ? `${sharedStyles.primary} ${styles.railActive}` : sharedStyles.primary}
          tabIndex={activeRail === "qa-rail-comment" ? 0 : -1}
          disabled={!interacting && !canComment}
          aria-label={interacting ? undefined : "Comment"}
          title={interacting ? undefined : "Comment"}
          aria-keyshortcuts={interacting ? "Escape" : canComment ? commentShortcut : undefined}
          aria-describedby={interacting ? "qa-interaction-hint" : undefined}
          data-motion="item"
          onClick={interacting ? onCancel : onComment}
        >
          {interacting ? (
            <>
              <MousePointer2 size={16} aria-hidden="true" />
              <span className={styles.railLabel}>Cancel</span>
              <kbd aria-hidden="true">Esc</kbd>
            </>
          ) : (
            <>
              <MessageSquareText size={16} aria-hidden="true" />
              {canComment && <kbd aria-hidden="true">{commentShortcut}</kbd>}
            </>
          )}
        </button>
        <button
          id="qa-rail-drafts"
          hidden={!hasDrafts}
          inert={!hasDrafts}
          disabled={!hasDrafts || interacting}
          type="button"
          className={styles.railDrafts}
          tabIndex={activeRail === "qa-rail-drafts" ? 0 : -1}
          aria-label={`Drafts ${draftCount}`}
          title="Drafts"
          aria-expanded={trayOpen}
          aria-controls="qa-drafts-panel"
          data-motion="item"
          onClick={() => onDrafts(!trayOpen)}
        >
          <List size={16} aria-hidden="true" />
          <span className={styles.railCount}>{draftCount}</span>
        </button>
        <button
          id="qa-rail-more"
          type="button"
          className={sharedStyles.iconButton}
          tabIndex={activeRail === "qa-rail-more" ? 0 : -1}
          disabled={interacting}
          popoverTarget="qa-more-tools"
          aria-expanded={moreOpen}
          aria-label="More tools"
          ref={moreButton}
          data-motion="item"
          onClick={() => onDrafts(false)}
        >
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      </div>
      <div
        id="qa-more-tools"
        className={styles.qaMore}
        popover="auto"
        role="group"
        aria-label="More tools"
        ref={setPopover}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            closeMore(event.currentTarget);
          } else if (event.key === "Tab") {
            const menu = event.currentTarget;
            window.setTimeout(() => menu.hidePopover(), 0);
          } else {
            moveControlFocus(event, "ArrowUp", "ArrowDown");
          }
        }}
      >
        <button type="button" tabIndex={-1} onClick={() => {
          if (menu.current) closeMore(menu.current);
          onTogglePins();
        }}>{pins ? "Hide pins" : "Show pins"}</button>
        {hasDrafts && (
          <button type="button" tabIndex={-1} disabled={!canComment} onClick={() => {
            if (menu.current) closeMore(menu.current, false);
            onViewJson();
          }}>
            View JSON
          </button>
        )}
        <button
          type="button"
          tabIndex={-1}
          disabled={busy}
          aria-keyshortcuts={toolbarShortcut}
          onClick={onHide}
        >
          Hide toolbar
          <kbd aria-hidden="true">{toolbarShortcutLabel}</kbd>
        </button>
      </div>
    </>
  );
};
