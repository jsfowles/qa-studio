import overlayStyles from "./PageOverlay.module.scss";
import styles from "./Widget.module.scss";
import { useCallback, useEffect, useRef, useState, type PointerEventHandler } from "react";
import { MousePointer2 } from "lucide-react";
import { pinPosition, placeMark, resolve, short, visible } from "../capture";
import { MarkShape } from "./Marks";
import { appliesAt, priorityNames, type Annotation, type Breakpoint, type DrawingTool, type Mark } from "../model";

export type ReviewMode = "list" | "pick" | "edit" | "draw";

type Box = { x: number; y: number; width: number; height: number; tag: string };

/**
 * The outline that follows the pointer while picking. It glides from one element to the next and
 * fades in and out, but stays locked to its element while the page scrolls.
 */
const PickOutline = ({ hover, viewWidth, viewHeight }: { hover: Element | null; viewWidth: number; viewHeight: number }) => {
  const rect = hover && visible(hover) ? hover.getBoundingClientRect() : null;
  const box: Box | null = rect && {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    tag: hover!.tagName.toLowerCase(),
  };
  // Keep the last place so the outline fades out where it was rather than jumping away first.
  const last = useRef<Box | null>(null);
  if (box) last.current = box;
  const shown = box ?? last.current;

  const [target, setTarget] = useState(hover);
  const [gliding, setGliding] = useState(false);
  if (hover !== target) {
    setTarget(hover);
    setGliding(Boolean(target && hover));
  }
  useEffect(() => {
    if (!gliding) return;
    // A glide lasts 180ms; scrolling ends it early so the outline never trails its element.
    const stop = () => setGliding(false);
    const timer = window.setTimeout(stop, 240);
    addEventListener("scroll", stop, { capture: true, passive: true, once: true });
    return () => {
      clearTimeout(timer);
      removeEventListener("scroll", stop, { capture: true });
    };
  }, [gliding, target]);

  if (!shown) return null;
  // The tag is at most 200px wide. It sits above the element, or below it near the top of the window, or inside
  // its top edge when the element fills the window. Near the right edge it hangs from the element's right side,
  // and it always stays 4px inside the window.
  const ring = 4;
  const above = shown.y >= 32;
  const fitsBelow = shown.y + shown.height + 32 <= viewHeight;
  const atEnd = shown.x + 204 > viewWidth;
  const tagPlace = {
    ...(above
      ? { bottom: "calc(100% + 8px)" }
      : fitsBelow
        ? { top: "calc(100% + 8px)" }
        : { top: Math.max(ring, ring - shown.y) }),
    ...(atEnd
      ? { right: Math.max(-ring, shown.x + shown.width - viewWidth + ring) }
      : { left: Math.max(-ring, ring - shown.x) }),
  };
  return (
    <div
      data-qa-outline
      aria-hidden="true"
      className={overlayStyles.targetOutline}
      data-shown={box ? "" : undefined}
      data-gliding={gliding ? "" : undefined}
      style={{
        translate: `${shown.x}px ${shown.y}px`,
        width: shown.width,
        height: shown.height,
      }}
    >
      <p className={overlayStyles.targetTag} style={tagPlace}>
        <MousePointer2 size={12} aria-hidden="true" />
        <span>{shown.tag}</span>
        Click to comment
      </p>
    </div>
  );
};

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
      {picking && <PickOutline hover={hover} viewWidth={view.width} viewHeight={view.height} />}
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
