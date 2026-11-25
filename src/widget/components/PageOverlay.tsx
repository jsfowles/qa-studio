import overlayStyles from "./PageOverlay.module.scss";
import styles from "./Widget.module.scss";
import { useCallback, useEffect, useRef, useState, type PointerEventHandler } from "react";
import { MousePointer2 } from "lucide-react";
import { pinPosition, placeMark, resolve, short, visible } from "../capture";
import { MarkShape } from "./Marks";
import { appliesAt, priorityNames, type Annotation, type Breakpoint, type DrawingTool, type Mark } from "../model";

export type ReviewMode = "list" | "pick" | "edit" | "draw";

const pageView = () => ({
  width: innerWidth,
  height: innerHeight,
  x: scrollX,
  y: scrollY,
});

export const usePageView = (drafts: Annotation[], edit: Annotation | null) => {
  const [view, setView] = useState(pageView);
  const frame = useRef(0);
  const schedule = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setView(pageView());
    });
  }, []);

  useEffect(() => {
    const resize = new ResizeObserver(schedule);
    resize.observe(document.documentElement);
    const mutation = new MutationObserver(schedule);
    mutation.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "src"],
    });
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [schedule]);

  useEffect(() => {
    const observer = new ResizeObserver(schedule);
    const nodes = new Set<Element>();
    const watch = (selector: string) => {
      const node = resolve(selector);
      if (node) nodes.add(node);
    };
    for (const item of edit ? [...drafts, edit] : drafts) {
      watch(item.capture.selector);
      for (const mark of item.marks) {
        for (const anchor of mark.anchors || []) watch(anchor.selector);
      }
    }
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [drafts, edit, schedule]);

  return view;
};

type PageOverlayProps = {
  mode: ReviewMode;
  view: ReturnType<typeof pageView>;
  breakpoint: Breakpoint | null;
  drafts: Annotation[];
  pins: boolean;
  hover: Element | null;
  edit: Annotation | null;
  tool: DrawingTool;
  stroke: Mark | null;
  pointerDown: PointerEventHandler<SVGSVGElement>;
  pointerMove: PointerEventHandler<SVGSVGElement>;
  pointerUp: PointerEventHandler<SVGSVGElement>;
  onCancelStroke: () => void;
  onOpenDraft: (item: Annotation) => void;
};

export const PageOverlay = ({
  mode,
  view,
  breakpoint,
  drafts,
  pins,
  hover,
  edit,
  tool,
  stroke,
  pointerDown,
  pointerMove,
  pointerUp,
  onCancelStroke,
  onOpenDraft,
}: PageOverlayProps) => {
  const picking = mode === "pick";
  const hoverRect = hover && visible(hover) ? hover.getBoundingClientRect() : null;
  const draftMarks = edit && (mode === "edit" || mode === "draw") ? edit.marks : [];
  const offset = { x: view.x, y: view.y };

  return (
    <>
      <svg
        data-qa-overlay
        className={`${overlayStyles.pageLayer} ${mode === "draw" ? overlayStyles.drawing : ""}`}
        aria-label={mode === "draw" ? `${tool} canvas` : undefined}
        aria-hidden={mode === "draw" ? undefined : true}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={onCancelStroke}
        onLostPointerCapture={onCancelStroke}
      >
        {hoverRect && picking && (
          <rect
            data-qa-outline
            x={hoverRect.x}
            y={hoverRect.y}
            width={hoverRect.width}
            height={hoverRect.height}
            className={overlayStyles.targetOutline}
          />
        )}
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
        drafts.map((item, i) => {
          if (
            item.capture.path !== location.pathname ||
            !breakpoint ||
            !appliesAt(item, view.width, breakpoint)
          )
            return null;
          const node = resolve(item.capture.selector);
          if (!visible(node)) return null;
          const position = pinPosition(item.capture, node.getBoundingClientRect(), view);
          if (!position) return null;
          return (
            <button
              key={item.id}
              className={`${overlayStyles.pin} ${styles[`priority_${item.priority}`]}`}
              style={position}
              aria-label={`Comment ${i + 1}, ${
                priorityNames[item.priority]
              } priority: ${short(item.comment, 70)}`}
              onClick={() => onOpenDraft(item)}
            >
              {i + 1}
            </button>
          );
        })}
      {hoverRect && picking && (
        <p
          aria-hidden="true"
          className={overlayStyles.targetTag}
          style={{
            // The tag is at most 200px wide; near the right edge it hangs from the element's right side instead.
            ...(hoverRect.x + 204 > view.width
              ? { right: Math.max(4, view.width - hoverRect.right) }
              : { left: Math.max(4, hoverRect.x) }),
            top: hoverRect.y >= 32 ? hoverRect.y - 28 : hoverRect.y + hoverRect.height + 4,
          }}
        >
          <MousePointer2 size={12} aria-hidden="true" />
          <span>{hover?.tagName.toLowerCase()}</span>
          Click to comment
        </p>
      )}
      {/* Always mounted so the mode change is announced; the rail's Cancel button points at it. */}
      <p id="qa-interaction-hint" role="status" className={overlayStyles.srOnly}>
        {picking
          ? "Select an element to comment on, or Tab to one and press Enter."
          : mode === "draw"
            ? tool === "rectangle"
              ? "Drag a rectangle. Hold Shift for a square."
              : `${tool === "arrow" ? "Drag an arrow" : "Drag a line"}. Hold Shift for straight lines.`
            : ""}
      </p>
    </>
  );
};
