import { useEffect, useEffectEvent, useState } from "react";
import { resolve, visible } from "@/widget/capture";
import type { Point } from "@/widget/model";

type PickerOptions = {
  host: HTMLElement;
  enabled: boolean;
  /** The selector of the target being replaced, when picking again. */
  reselecting: string | null;
  onSelect: (node: Element, point: Point | undefined, sameTarget: boolean) => void;
};

const hitsBackdrop = ({ target, clientX, clientY }: MouseEvent) => {
  if (!(target instanceof HTMLDialogElement) || !target.matches(":modal")) return false;
  const { left, top, right, bottom } = target.getBoundingClientRect();
  return clientX < left || clientX > right || clientY < top || clientY > bottom;
};

export const useElementPicker = ({ host, enabled, reselecting, onSelect }: PickerOptions) => {
  const [hover, setHover] = useState<Element | null>(null);

  // Picking a replacement starts on the target being replaced.
  useEffect(() => {
    if (!enabled) return;
    const node = reselecting === null ? null : resolve(reselecting);
    node?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    setHover(node);
  }, [enabled, reselecting]);

  const select = useEffectEvent((node: EventTarget | null, point?: Point) => {
    if (
      !(node instanceof Element) ||
      node === host ||
      node === document.documentElement ||
      node === document.body ||
      !visible(node)
    ) return;

    const sameTarget = reselecting !== null && resolve(reselecting) === node;
    setHover(null);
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
        !event.composedPath().includes(host) && !hitsBackdrop(event) ? node : null);
    };
    const onClick = (event: MouseEvent) => {
      if (event.composedPath().includes(host) || hitsBackdrop(event)) return;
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
      setHover(null);
    };
  }, [enabled, host]);

  return { hover };
};
