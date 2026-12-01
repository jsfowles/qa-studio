import styles from "./CommentEditor.module.scss";
import sharedStyles from "./Widget.module.scss";
import { Fragment, type Ref } from "react";
import { ArrowUpRight, Minus, Monitor, Paperclip, RectangleHorizontal, Smartphone, Tablet, Undo2 } from "lucide-react";
import { captureLabel, placeCapturedMark } from "@/widget/capture";
import { MarkShape } from "./Marks";
import { priorityNames, targetsOf, type Annotation, type Breakpoint, type DrawingTool } from "@/widget/model";

const devices = [
  { id: "mobile", label: "Mobile", Icon: Smartphone },
  { id: "tablet", label: "Tablet", Icon: Tablet },
  { id: "desktop", label: "Desktop", Icon: Monitor },
] as const;

export type CommentEditorProps = {
  edit: Annotation;
  breakpoint: Breakpoint | null;
  width: number;
  busy: boolean;
  nativeAttachments: boolean;
  attachId: string | null;
  watchAttachments: Ref<HTMLDivElement>;
  setAttachId: (id: string | null) => void;
  setEdit: (item: Annotation) => void;
  startDrawing: (kind: DrawingTool) => void;
  addImage: (file?: File) => Promise<void>;
  onImageLoad: (node: Element) => void;
  saveDraft: () => void;
};

/** The editor's attachments menu, for a caller that has to know it is open or close it. */
export const attachmentsMenu = (shadow: ShadowRoot, closeFallback: () => void) => {
  const menu = shadow.getElementById("qa-attachments");
  const native = Boolean(menu?.hasAttribute("popover"));
  return {
    opener: '[aria-controls="qa-attachments"]',
    isOpen: Boolean(menu && (native ? menu.matches(":popover-open") : !menu.hidden)),
    close: () => {
      if (native) menu?.hidePopover();
      else closeFallback();
    },
  };
};

export const CommentEditor = ({
  edit,
  breakpoint,
  width,
  busy,
  nativeAttachments,
  attachId,
  watchAttachments,
  setAttachId,
  setEdit,
  startDrawing,
  addImage,
  onImageLoad,
  saveDraft,
}: CommentEditorProps) => (
  <form
    id="qa-comment-form"
    className={styles.editor}
    aria-label="QA comment"
    onKeyDown={(event) => {
      if (event.defaultPrevented || event.nativeEvent.isComposing ||
          event.key !== "Enter" || event.altKey || event.shiftKey ||
          event.metaKey === event.ctrlKey) return;
      event.preventDefault();
      const form = event.currentTarget;
      const attachmentsOpen = nativeAttachments
        ? form.querySelector("#qa-attachments")?.matches(":popover-open")
        : attachId === edit.id;
      if (!busy && !attachmentsOpen && !event.repeat) form.requestSubmit();
    }}
    onSubmit={(e) => {
      e.preventDefault();
      saveDraft();
    }}
  >
    <div className={styles.composerContext} data-motion="item">
      <span title={captureLabel(edit)}>{captureLabel(edit)}</span>
      <span>{breakpoint?.label || edit.capture.breakpoint.label} {width}px</span>
    </div>
    <div className={styles.field} data-motion="item">
      <textarea
        id="qa-comment"
        aria-label="Comment"
        maxLength={4000}
        value={edit.comment}
        required
        onChange={(e) =>
          setEdit({ ...edit, comment: e.target.value })
        }
        onPaste={(event) => {
          const image = Array.from(event.clipboardData.files).find((file) =>
            file.type.startsWith("image/"),
          );
          if (!image || busy) return;
          event.preventDefault();
          void addImage(image);
        }}
        placeholder="What needs changing?"
      />
    </div>
    <div className={styles.composerTools} data-motion="item">
      <div
        className={styles.markupTools}
        role="group"
        aria-label="Markup and attachments"
      >
        <button
          type="button"
          aria-label="Arrow"
          title="Arrow"
          onClick={() => startDrawing("arrow")}
        >
          <ArrowUpRight size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Line"
          title="Line"
          onClick={() => startDrawing("line")}
        >
          <Minus size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Rectangle"
          title="Rectangle"
          onClick={() => startDrawing("rectangle")}
        >
          <RectangleHorizontal size={16} aria-hidden="true" />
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
          <Undo2 size={16} aria-hidden="true" />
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
          <Paperclip size={16} aria-hidden="true" />
          <span className={styles.attachLabel}>Attach</span>
        </button>
      </div>
      <div
        id="qa-attachments"
        className={styles.imageTools}
        popover={nativeAttachments ? "auto" : undefined}
        ref={nativeAttachments ? watchAttachments : undefined}
        hidden={!nativeAttachments && attachId !== edit.id}
        role="group"
        aria-label="Attachments"
      >
        <div className={styles.attachActions}>
          <label className={`${sharedStyles.buttonLike} ${styles.uploadButton}`}>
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
        <div className={styles.field}>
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
    <div id="qa-scope" className={styles.scopeFields} data-motion="item">
      <fieldset className={styles.targetTools}>
        <legend>Applies to</legend>
        <div className={styles.deviceChoices}>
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
      <fieldset className={styles.targetTools}>
        <legend>Width range (px)</legend>
        <div className={styles.widthFields}>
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
    <div className={styles.composerPriority} data-motion="item">
      <span id="qa-priority">Priority</span>
      <div className={styles.priorityTools} role="group" aria-labelledby="qa-priority">
        {(["low", "medium", "high"] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={`${styles.priorityChoice} ${sharedStyles[`priority_${value}`]}`}
            aria-pressed={edit.priority === value}
            onClick={() => setEdit({ ...edit, priority: value })}
          >
            <span className={styles.priorityDot} aria-hidden="true" />
            {priorityNames[value]}
          </button>
        ))}
      </div>
    </div>
    {edit.screenshot && (
      <figure id="qa-image-preview" className={styles.imagePreview} tabIndex={-1} data-motion="item">
        <CapturePreview
          item={edit}
          onLoad={onImageLoad}
        />
        <figcaption>
          Image attached
          <button
            type="button"
            onClick={() =>
              setEdit({
                ...edit,
                screenshot: null,
                imageFrame: undefined,
                imageType: undefined,
              })
            }
          >
            Remove image
          </button>
        </figcaption>
      </figure>
    )}
  </form>
);

const CapturePreview = ({
  item,
  onLoad,
}: {
  item: Annotation;
  onLoad: (node: Element) => void;
}) => {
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
      className={styles.captureImage}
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
};
