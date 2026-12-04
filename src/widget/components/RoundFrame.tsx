import { useEffect, useRef, type ComponentProps } from "react";
import { noteParam, roundParam } from "../round-view";
import type { RoundPins } from "./RoundPins";
import s from "./RoundView.module.scss";

type Pins = ComponentProps<typeof RoundPins>;
type PreviewFrame = HTMLIFrameElement & { renderRoundPins?: (props: Pins) => void };

// The child resolves selectors and measures pins in its own viewport. The parent owns selection.
export const connectRoundFrame = (render: (props: Pins) => void) => {
  const frame = window.frameElement as PreviewFrame | null;
  if (!frame?.hasAttribute("data-qa-round-frame")) return false;
  frame.renderRoundPins = render;
  frame.dispatchEvent(new Event("qa-frame-ready"));
  window.addEventListener("pagehide", () => { delete frame.renderRoundPins; }, { once: true });
  return true;
};

export const RoundFrame = ({ width, src, sidePanel, pins, onFailure }: {
  width: number; src: string; sidePanel: boolean; pins: Pins; onFailure: () => void;
}) => {
  const ref = useRef<PreviewFrame>(null);
  useEffect(() => {
    const frame = ref.current!;
    const render = () => frame.renderRoundPins?.(pins);
    frame.addEventListener("qa-frame-ready", render);
    render();
    return () => frame.removeEventListener("qa-frame-ready", render);
  }, [pins]);
  useEffect(() => {
    const frame = ref.current!;
    const stage = frame.parentElement!;
    const scrollPreview = (event: WheelEvent) => {
      if (event.target !== stage || event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const doc = frame.contentDocument;
      if (!doc) return;
      // Wheel events on the margins never enter the embedded page.
      const box = frame.getBoundingClientRect();
      const y = Math.max(0, Math.min(box.height - 1, event.clientY - box.top));
      let node = doc.elementFromPoint(box.width / 2, y);
      const modal = doc.querySelector("dialog:modal");
      if (modal && !modal.contains(node)) node = doc.elementFromPoint(box.width / 2, box.height / 2);
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
        event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? box.height : 1;
      const top = event.deltaY * unit;
      for (; node && node !== doc.scrollingElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/^(auto|scroll|overlay)$/.test(style.overflowY) && node.scrollHeight > node.clientHeight) {
          const before = node.scrollTop;
          node.scrollBy({ top, behavior: "instant" });
          if (before !== node.scrollTop || style.overscrollBehaviorY !== "auto") return;
        }
        if (node === modal) return;
      }
      if (!modal) doc.scrollingElement?.scrollBy({ top, behavior: "instant" });
    };
    stage.addEventListener("wheel", scrollPreview, { passive: false });
    return () => stage.removeEventListener("wheel", scrollPreview);
  }, []);
  useEffect(() => {
    const frame = ref.current!;
    const check = () => { if (!frame.renderRoundPins) onFailure(); };
    const syncLocation = () => {
      try {
        const href = frame.contentWindow?.location.href;
        if (!href || href === "about:blank" || href === src) return;
        const url = new URL(href);
        if (url.origin !== location.origin) { onFailure(); return; }
        const original = new URL(src);
        if (original.pathname === url.pathname && original.search === url.search) return;
        url.searchParams.set(roundParam, original.searchParams.get(roundParam)!);
        url.searchParams.delete(noteParam);
        location.assign(url.href);
      } catch {
        onFailure();
      }
    };
    const navigation = window.setInterval(syncLocation, 250);
    const timer = window.setTimeout(check, 12000);
    return () => { clearTimeout(timer); clearInterval(navigation); };
  }, [src, onFailure]);
  return <div className={s.stage} data-side-panel={sidePanel || undefined}>
    <iframe ref={ref} title="Responsive QA preview" data-qa-round-frame="" src={src}
      style={{ width }} referrerPolicy="same-origin" />
  </div>;
};
