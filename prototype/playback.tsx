// Read-only live review prototype. No draft, auth, network, or storage mutations.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { replaySchema, appliesAt, breakpointAt, type Replay } from "../src/shared/model";
import { MarkShape } from "../src/shared/Marks";
import { resolve, visible, placeMark, pinPosition } from "../src/widget/capture";
import css from "../src/widget/widget.css?inline";

const script = document.currentScript as HTMLScriptElement;
const origin = script.dataset.studioOrigin || new URL(script.src).origin;
const session = new URLSearchParams(location.search).get("qaPlayback") || (window.name.startsWith("qa-playback:") ? window.name.slice(12) : "");
function send(type: string, data: object = {}) {
  parent.postMessage({ type, session, ...data }, origin);
}
function target(item: Replay["annotations"][number]) {
  if (item.capture.path !== location.pathname) return null;
  const node = resolve(item.capture.selector);
  const classes = item.capture.classes.split(/\s+/).filter(Boolean);
  return visible(node) && (!classes.length || classes.every(c => node.classList.contains(c))) ? node : null;
}
function Playback() {
  const [file, setFile] = useState<Replay | null>(null);
  const [id, setId] = useState("");
  const [jump, setJump] = useState(0);
  const [pins, setPins] = useState(true);
  const [, tick] = useState(0);
  useEffect(() => {
    let frame = 0;
    const refresh = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; tick(n => n + 1); }); };
    const receive = (e: MessageEvent) => {
      if (e.origin === "null" || e.origin !== origin || e.source !== parent || e.data?.session !== session) return;
      if (e.data.type === "qa-playback:pins" && typeof e.data.show === "boolean") setPins(e.data.show);
      if (e.data.type === "qa-playback:ping") send("qa-playback:ready", { path: location.pathname });
      if (e.data.type === "qa-playback:load") {
        const parsed = replaySchema.safeParse(e.data.replay);
        if (parsed.success) { setFile(parsed.data); setId(""); }
        else send("qa-playback:error", { message: "This JSON cannot be replayed." });
      } else if (e.data.type === "qa-playback:select" && typeof e.data.id === "string") { setId(e.data.id); setJump(n=>n+1); }
    };
    const resize = new ResizeObserver(refresh);
    resize.observe(document.body);
    const mutation = new MutationObserver(refresh);
    mutation.observe(document.body, { childList: true, subtree: true, attributes: true });
    window.addEventListener("message", receive);
    window.addEventListener("resize", refresh);
    window.addEventListener("scroll", refresh, true);
    void document.fonts.ready.then(()=>send("qa-playback:ready", { path: location.pathname }));
    return () => { resize.disconnect(); mutation.disconnect(); cancelAnimationFrame(frame); window.removeEventListener("message", receive); window.removeEventListener("resize", refresh); window.removeEventListener("scroll", refresh, true); };
  }, []);
  const item = file?.annotations.find(a => a.id === id);
  useEffect(() => {
    if (!item) return;
    let stale = false;
    const settle = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    const restore = async () => {
      const node = target(item);
      if (node) {
        // Legacy exports lack an explicit accordion state. Compare captured
        // geometry with both settled states without changing the export.
        const matchHeight = async (details: HTMLDetailsElement, box: Element, height: number) => {
          const open = details.open;
          const measure = async (value: boolean) => {
            if (stale) return Infinity;
            details.open = value;
            box.getBoundingClientRect();
            for (const animation of details.getAnimations({ subtree: true })) {
              if (animation instanceof CSSTransition) animation.finish();
            }
            // Details content reflows on the following frame, even after
            // transitions finish. Normal clicks keep the site's own motion.
            await settle();
            return Math.abs(box.getBoundingClientRect().height - height);
          };
          const closed = await measure(false);
          if (stale) return;
          const expanded = await measure(true);
          if (!stale) await measure(closed === expanded ? open : expanded < closed);
        };
        const inside = node instanceof HTMLDetailsElement ? node : node.querySelector("details");
        if (inside) await matchHeight(inside, node, item.capture.rect.height);
        for (let p = node.parentElement; p && !stale; p = p.parentElement) {
          if (!(p instanceof HTMLDetailsElement)) continue;
          const saved = item.capture.parent;
          const height = Number.parseFloat(saved?.styles.height || "");
          if (saved && resolve(saved.selector) === p && Number.isFinite(height)) await matchHeight(p, p, height);
          else if (!p.querySelector("summary")?.contains(node)) p.open = true;
        }
      }
      if (stale) return;
      const focus = node || resolve(item.capture.parent?.selector || "main");
      if (focus) {
        const r = focus.getBoundingClientRect();
        window.scrollTo({ top: scrollY+r.top-Math.max(110,(innerHeight-r.height)/2), behavior: "instant" });
      }
    };
    void restore();
    return () => { stale = true; };
  }, [item, jump]);
  const width = innerWidth, height = innerHeight;
  const bp = file ? breakpointAt(file, width) : null;
  const applies = Boolean(item && bp && appliesAt(item, width, bp));
  const node = item ? target(item) : null;
  const rect = node?.getBoundingClientRect();
  const marks = applies && node ? item!.marks.map(m => placeMark(m, item!)).filter(m => m !== null) : [];
  const missing = applies && node ? item!.marks.length - marks.length : item?.marks.length || 0;
  const status = JSON.stringify({ id, found: Boolean(node), applies, marks: marks.length, missing, width });
  useEffect(() => { send("qa-playback:state", JSON.parse(status)); }, [status]);
  return <>
    <svg className="page-layer" width={width} height={height} aria-hidden="true">
      {applies && rect && <rect className="target-outline" x={rect.x} y={rect.y} width={rect.width} height={rect.height}/>}
      {marks.map(mark => <MarkShape key={mark.id} mark={mark} offset={{ x: scrollX, y: scrollY }}/>) }
    </svg>
    {pins && file?.annotations.map((a,i) => {
      if (a.capture.path !== location.pathname || !bp || !appliesAt(a, width, bp)) return null;
      const element = target(a);
      if (!element) return null;
      const position = pinPosition(a.capture, element.getBoundingClientRect(), { width, height });
      if (!position) return null;
      return (
        <button
          key={a.id}
          className={`pin priority-${a.priority}`}
          style={position}
          aria-label={`Comment ${i + 1}`}
          onClick={() => {
            setId(a.id);
            send("qa-playback:selected", { id: a.id });
          }}
        >
          {i + 1}
        </button>
      );
    })}
  </>;
}
if (parent !== window && script.isConnected && session && /^[a-f0-9-]{36}$/.test(session) && !document.getElementById("qa-studio-playback")) {
  const host = document.createElement("div"); host.id = "qa-studio-playback";
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style"); style.textContent = css; shadow.append(style);
  const content = document.createElement("div"); shadow.append(content); document.body.append(host);
  const root = createRoot(content); root.render(<Playback/>);
  const dispose = () => {
    window.removeEventListener("pagehide", dispose);
    script.removeEventListener("qa-playback:dispose", dispose);
    root.unmount();
    host.remove();
  };
  script.addEventListener("qa-playback:dispose", dispose, { once: true });
  window.addEventListener("pagehide", dispose, { once: true });
}
