import { useEffect, useEffectEvent, useRef, useState } from "react";
import { resolve, visible } from "./capture";
import type { Point } from "./model";

type PickerOptions = {
  host: HTMLElement;
  enabled: boolean;
  onSelect: (node: Element, point: Point | undefined, sameTarget: boolean) => void;
};

export const useElementPicker = ({ host, enabled, onSelect }: PickerOptions) => {
  const [hover, setHover] = useState<Element | null>(null);
  const previousSelector = useRef<string | null>(null);

  const cancel = () => {
    const wasReselecting = previousSelector.current !== null;
    previousSelector.current = null;
    setHover(null);
    return wasReselecting;
  };

  const reselect = (selector: string) => {
    const node = resolve(selector);
    node?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    previousSelector.current = selector;
    setHover(node);
  };

  const select = useEffectEvent((node: EventTarget | null, point?: Point) => {
    if (
      !(node instanceof Element) ||
      node === host ||
      node === document.documentElement ||
      node === document.body ||
      !visible(node)
    ) return;

    const selector = previousSelector.current;
    const sameTarget = selector !== null && resolve(selector) === node;
    cancel();
    onSelect(node, point, sameTarget);
  });

  useEffect(() => {
    if (!enabled) return;

    // Decorative text can inherit pointer-events: none from its layout container.
    const textHits = document.createElement("style");
    textHits.textContent = `
      :where(span, small, strong, em, b, i, time, label, p, h1, h2, h3, h4, h5, h6):not(:empty):not(:has(*)):not([aria-hidden="true"], [aria-hidden="true"] *) {
        pointer-events: auto !important;
      }
    `;
    document.head.append(textHits);

    const onMove = (event: PointerEvent) => {
      const node = event.target;
      setHover(node instanceof Element && node !== document.body && node !== document.documentElement &&
        !event.composedPath().includes(host) ? node : null);
    };
    const onClick = (event: MouseEvent) => {
      if (event.composedPath().includes(host)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      select(event.target, { x: event.clientX + scrollX, y: event.clientY + scrollY });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.key !== "Enter" ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.composedPath().includes(host)) return;
      const node = document.activeElement;
      if (!node || node === document.body) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      select(node);
    };

    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      textHits.remove();
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [enabled, host]);

  return { hover, cancel, reselect };
};
