import { useEffect, useEffectEvent, useState } from "react";
import { backdropSuffix, resolve, selectorFor, targetBox, visible } from "@/widget/capture";
import type { Point } from "@/widget/model";

type PickerOptions = {
  host: HTMLElement;
  enabled: boolean;
  /** The selector of the target being replaced, when picking again. */
  reselecting: string | null;
  onSelect: (node: Element, point: Point | undefined, sameTarget: boolean, backdrop: boolean) => void;
};

const backdropDialog = ({ target, clientX, clientY }: MouseEvent) => {
  if (!(target instanceof HTMLDialogElement) || !target.matches(":modal")) return null;
  const { left, top, right, bottom } = target.getBoundingClientRect();
  return clientX < left || clientX > right || clientY < top || clientY > bottom ? target : null;
};

export const useElementPicker = ({ host, enabled, reselecting, onSelect }: PickerOptions) => {
  const [hover, setHover] = useState<Element | "backdrop" | null>(null);

  // Picking a replacement starts on the target being replaced.
  useEffect(() => {
    if (!enabled) return;
    if (reselecting?.endsWith(backdropSuffix) && targetBox(reselecting)) {
      setHover("backdrop");
      return;
    }
    const node = reselecting === null ? null : resolve(reselecting);
    node?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    setHover(node);
  }, [enabled, reselecting]);

  const select = useEffectEvent((node: EventTarget | null, point?: Point, backdrop = false) => {
    if (
      !(node instanceof Element) ||
      node === host ||
      node === document.documentElement ||
      node === document.body ||
      !visible(node)
    ) return;

    const sameTarget = reselecting !== null && (backdrop
      ? reselecting === selectorFor(node) + backdropSuffix
      : resolve(reselecting) === node);
    setHover(null);
    onSelect(node, point, sameTarget, backdrop);
  });

  useEffect(() => {
    if (!enabled) return;

    const pickerStyles = document.createElement("style");
    pickerStyles.textContent = `
      /* Decorative text can inherit pointer-events: none from its layout container. */
      :where(span, small, strong, em, b, i, time, label, p, h1, h2, h3, h4, h5, h6):not(:empty):not(:has(*)):not([aria-hidden="true"], [aria-hidden="true"] *) {
        pointer-events: auto !important;
      }
      @media (any-pointer: fine) {
        :root, :root *, :modal::backdrop {
          cursor: crosshair !important;
        }
      }
    `;
    document.head.append(pickerStyles);

    let dismiss: { dialog: HTMLDialogElement; original: string } | null = null;
    let restoreTimer = 0;
    const restoreDismiss = () => {
      clearTimeout(restoreTimer);
      if (dismiss?.dialog.getAttribute("closedby") === "closerequest") {
        dismiss.dialog.setAttribute("closedby", dismiss.original);
      }
      dismiss = null;
    };
    const onDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      restoreDismiss();
      const dialog = backdropDialog(event);
      const original = dialog?.getAttribute("closedby");
      if (!dialog || original?.toLowerCase() !== "any") return;
      // Native light dismiss runs before click, so suspend it for this gesture.
      dismiss = { dialog, original };
      dialog.setAttribute("closedby", "closerequest");
    };
    const onUp = (event: PointerEvent) => {
      if (dismiss && event.isPrimary) restoreTimer = window.setTimeout(restoreDismiss, 0);
    };
    const onMove = (event: PointerEvent) => {
      const node = event.target;
      setHover(node instanceof Element && node !== document.body && node !== document.documentElement &&
        !event.composedPath().includes(host) ? (backdropDialog(event) ? "backdrop" : node) : null);
    };
    const onClick = (event: MouseEvent) => {
      if (event.composedPath().includes(host)) return;
      const backdrop = event.detail > 0 && Boolean(backdropDialog(event));
      event.preventDefault();
      event.stopImmediatePropagation();
      select(event.target, { x: event.clientX + scrollX, y: event.clientY + scrollY }, backdrop);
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
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", restoreDismiss, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      pickerStyles.remove();
      restoreDismiss();
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", restoreDismiss, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
      setHover(null);
    };
  }, [enabled, host]);

  return { hover };
};
