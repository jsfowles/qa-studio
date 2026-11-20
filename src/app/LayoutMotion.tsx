import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

export function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  const lastContent = useRef<ReactNode>(null);
  useLayoutEffect(() => {
    if (open) lastContent.current = children;
  }, [open, children]);
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      const field = host.current?.querySelector<HTMLElement>("[data-reveal-focus]");
      field?.focus({ preventScroll: true });
      return;
    }
    const transitions = host.current?.getAnimations() ?? [];
    function unmount() {
      lastContent.current = null;
      setMounted(false);
    }
    if (!transitions.length) {
      unmount();
      return;
    }
    let closed = true;
    void Promise.allSettled(transitions.map((transition) => transition.finished)).then(() => {
      if (closed) unmount();
    });
    return () => { closed = false; };
  }, [open]);
  return <div ref={host} className="studio-reveal" data-open={open} inert={!open}>
    <div>{open ? children : mounted && lastContent.current}</div>
  </div>;
}

// Measure each side of the React update. CSS takes over from the current on-screen position.
export function changeLayout(list: HTMLElement | null, update: () => void, rows?: string) {
  if (!list || !matchMedia("(prefers-reduced-motion: no-preference)").matches) {
    update();
    return;
  }

  const before = new Map(Array.from(rows ? list.querySelectorAll<HTMLElement>(rows) : [], row =>
    [row.id, row.getBoundingClientRect().top] as const,
  ));
  const height = list.getBoundingClientRect().height;
  flushSync(update);
  if (!list.isConnected) return;
  list.classList.add("measuring-list");
  list.style.removeProperty("block-size");
  const current = rows ? Array.from(list.querySelectorAll<HTMLElement>(rows)) : [];
  for (const row of current) row.style.removeProperty("translate");
  const offsets = new Map(current.map(row => {
    const top = before.get(row.id);
    return [row, top === undefined ? 0 : top - row.getBoundingClientRect().top] as const;
  }));
  const moves = current.map(row => {
    const parent = rows && row.parentElement?.closest<HTMLElement>(rows);
    return offsets.get(row)! - (parent ? offsets.get(parent) ?? 0 : 0);
  });
  if (list.hasAttribute("data-resize")) list.style.blockSize = height + "px";
  current.forEach((row, i) => {
    if (moves[i]) row.style.translate = `0 ${moves[i]}px`;
  });
  // Commit the starting positions before releasing them to their new layout.
  list.getBoundingClientRect();
  list.classList.remove("measuring-list");
  list.style.removeProperty("block-size");
  for (const row of current) row.style.removeProperty("translate");
}
