import overlayStyles from "./PageOverlay.module.scss";
import styles from "./Widget.module.scss";
import { useEffect, useMemo, useReducer, type PointerEventHandler } from "react";
import { backdropBox, pinPosition, placeMark, resolve, short, targetBox, visible } from "@/widget/capture";
import { MarkShape } from "./Marks";
import { appliesAt, priorityNames, type Annotation, type Breakpoint, type DrawingTool, type Mark } from "@/widget/model";

import type { ReviewMode } from "@/widget/widget-state";

type DraftPin = { item: Annotation; number: number };

const useOverlayGeometry = (
  active: boolean,
  pins: DraftPin[],
  markTarget: string | undefined,
  marks: Mark[] | undefined,
) => {
  const [, refresh] = useReducer((revision: number) => revision + 1, 0);
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        refresh();
      });
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(document.documentElement);
    const watch = (selector: string) => {
      const node = resolve(selector);
      if (node) resize.observe(node);
    };
    for (const { item } of pins) watch(item.capture.selector);
    if (markTarget) watch(markTarget);
    for (const mark of marks ?? []) {
      for (const anchor of mark.anchors ?? []) watch(anchor.selector);
    }

    const mutation = new MutationObserver(schedule);
    mutation.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "src", "open"],
    });
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, [active, pins, markTarget, marks]);
};

type PageOverlayProps = {
  mode: ReviewMode;
  width: number;
  breakpoint: Breakpoint | null;
  drafts: Annotation[];
  pageDraftIds: ReadonlySet<string>;
  pins: boolean;
  hover: Element | "backdrop" | null;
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
  width,
  breakpoint,
  drafts,
  pageDraftIds,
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
  const draftPins = useMemo(() => {
    if (!pins || mode === "pick" || mode === "draw" || !breakpoint) return [];
    return drafts.flatMap((item, i) =>
      pageDraftIds.has(item.id) && item.capture.path === location.pathname && appliesAt(item, width, breakpoint)
        ? [{ item, number: i + 1 }] : []
    );
  }, [pins, mode, breakpoint, drafts, pageDraftIds, width]);
  const marks = (mode === "edit" || mode === "draw") && edit?.marks.length ? edit.marks : undefined;
  const active = Boolean((picking && hover) || mode === "draw" || marks || draftPins.length);
  useOverlayGeometry(active, draftPins, marks ? edit?.capture.selector : undefined, marks);
  const rect = !picking ? null : hover === "backdrop" ? backdropBox() :
    visible(hover) ? hover.getBoundingClientRect() : null;
  const targetText = rect && hover && hover !== "backdrop" && !hover.childElementCount
    ? short(hover.textContent, 32) : "";
  const offset = { x: scrollX, y: scrollY };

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
        {marks?.map((mark) => {
          const placed = edit && placeMark(mark, edit);
          return placed ? (
            <MarkShape key={mark.id} mark={placed} offset={offset} />
          ) : null;
        })}
        {stroke && <MarkShape mark={stroke} offset={offset} />}
      </svg>
      {draftPins.map(({ item, number }) => {
        const box = targetBox(item.capture.selector);
        if (!box) return null;
        const position = pinPosition(item.capture, box, { width, height: innerHeight });
        if (!position) return null;
        return (
          <button
            key={item.id}
            className={`${overlayStyles.pin} ${styles[`priority_${item.priority}`]}`}
            style={position}
            aria-label={`Comment ${number}, ${
              priorityNames[item.priority]
            } priority: ${short(item.comment, 70)}`}
            onClick={() => onOpenDraft(item)}
          >
            {number}
          </button>
        );
      })}
      {rect && hover && (
        <>
          <div
            data-qa-outline
            aria-hidden="true"
            className={overlayStyles.targetOutline}
            style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
          />
          <span
            aria-hidden="true"
            className={overlayStyles.targetLabel}
            style={{ left: Math.max(4, Math.min(rect.left, width - 164)), top: Math.max(4, rect.top - 26) }}
          >
            {hover === "backdrop" ? "Modal backdrop" : hover.localName}
            {targetText && ` · ${targetText}`}
          </span>
        </>
      )}
      {/* Always mounted so the mode change is announced; the rail's Cancel button points at it. */}
      <p id="qa-interaction-hint" role="status" className={picking ? overlayStyles.pickHint : overlayStyles.srOnly}>
        {picking
          ? <>
              <span className={overlayStyles.clickHint}>Click an element to comment</span>
              <span className={overlayStyles.tapHint}>Tap an element to comment</span>
              <span className={overlayStyles.srOnly}>. Or Tab to one and press Enter.</span>
            </>
          : mode === "draw"
            ? tool === "rectangle"
              ? "Drag a rectangle. Hold Shift for a square."
              : `${tool === "arrow" ? "Drag an arrow" : "Drag a line"}. Hold Shift for straight lines.`
            : ""}
      </p>
    </>
  );
};
