import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { resolve, selectorFor } from "./capture";
import type { Annotation, DrawingTool, Mark, Point } from "./model";

const nodeAnchor = (node: Element) => {
  const box = node.getBoundingClientRect();
  return {
    selector: selectorFor(node),
    rect: { x: box.x + scrollX, y: box.y + scrollY, width: box.width, height: box.height },
  };
};

const anchorFor = (host: HTMLElement, point: Point, fallback: Element | null) => {
  const node = document
    .elementsFromPoint(point.x - scrollX, point.y - scrollY)
    .find((at) => at !== document.body && at !== document.documentElement && !host.contains(at))
    ?? fallback;
  return node
    ? nodeAnchor(node)
    : {
      selector: "body",
      rect: { x: 0, y: 0, width: innerWidth, height: document.body.scrollHeight },
    };
};

const anchorMark = (mark: Mark, { selector, rect }: Annotation["capture"], host: HTMLElement) => {
  const first = mark.points[0];
  const last = mark.points[mark.points.length - 1];
  const travelled = mark.points.length > 1 && Math.hypot(last.x - first.x, last.y - first.y) >= 1;
  if (!travelled) return null;

  const rectangle = mark.kind === "rectangle";
  if (rectangle && (first.x === last.x || first.y === last.y)) return null;

  const node = resolve(selector);
  const anchors = rectangle
    ? [node ? nodeAnchor(node) : anchorFor(host, { x: rect.x + 1, y: rect.y + 1 }, null)]
    : [anchorFor(host, first, node), anchorFor(host, last, node)];
  return { ...mark, anchors };
};

const constrain = (mark: Mark, shift: boolean): Mark => {
  if (!shift) return mark;

  const first = mark.points[0];
  const last = mark.points[mark.points.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  if (mark.kind === "rectangle") {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    return {
      ...mark,
      points: [first, { x: first.x + Math.sign(dx || 1) * size, y: first.y + Math.sign(dy || 1) * size }],
    };
  }

  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  const x = Math.round(Math.cos(angle));
  const y = Math.round(Math.sin(angle));
  const length = Math.hypot(dx, dy) / (x && y ? Math.SQRT2 : 1);
  return { ...mark, points: [first, { x: first.x + x * length, y: first.y + y * length }] };
};

type DrawingOptions = {
  host: HTMLElement;
  enabled: boolean;
  tool: DrawingTool;
  edit: Pick<Annotation, "capture" | "priority"> | null;
  onFinish: (mark: Mark | null) => void;
};

const documentPoint = (event: ReactPointerEvent<SVGSVGElement>) => ({
  x: event.clientX + scrollX,
  y: event.clientY + scrollY,
});

export const useDrawing = ({ host, enabled, tool, edit, onFinish }: DrawingOptions) => {
  const [stroke, setStroke] = useState<Mark | null>(null);
  const rawStroke = useRef<Mark | null>(null);

  const cancel = () => {
    rawStroke.current = null;
    setStroke(null);
  };

  // A stroke in progress does not survive leaving the drawing or changing tool.
  useEffect(() => {
    cancel();
  }, [enabled, tool]);

  useEffect(() => {
    if (!enabled) return;
    const preview = (shift: boolean) => {
      if (rawStroke.current) setStroke(constrain(rawStroke.current, shift));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Shift" && !event.isComposing) preview(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift") preview(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keyup", onKeyUp, true);
    };
  }, [enabled]);

  const pointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || !enabled || !edit) return;
    const point = documentPoint(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    const next: Mark = {
      id: crypto.randomUUID(),
      kind: tool,
      points: [point, point],
      frame: { width: innerWidth, height: innerHeight, scrollX, scrollY },
      color: edit.priority === "high" ? "red" : edit.priority === "medium" ? "amber" : "blue",
    };
    rawStroke.current = next;
    setStroke(next);
  };

  const moveStroke = (event: ReactPointerEvent<SVGSVGElement>) => {
    const old = rawStroke.current;
    if (!old || !edit) return null;
    const point = documentPoint(event);
    const raw = { ...old, points: [old.points[0], point] };
    rawStroke.current = raw;
    const next = constrain(raw, event.shiftKey);
    setStroke(next);
    return next;
  };

  const pointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!rawStroke.current) return;
    const mark = moveStroke(event);
    cancel();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (mark && edit) onFinish(anchorMark(mark, edit.capture, host));
  };

  return {
    overlay: { tool, stroke, pointerDown, pointerMove: moveStroke, pointerUp, onCancelStroke: cancel },
  };
};
