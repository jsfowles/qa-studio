/**
 * Animates size changes of the widget's surfaces, which opt in with `data-motion="<name>"`. A surface that
 * replaces one with the same name, such as the toolbar replacing the launcher, grows from the old one's size.
 * Surfaces fade in through CSS.
 */
type Size = { width: number; height: number; name: string };

const sizeOf = (node: HTMLElement): Size => ({
  width: node.offsetWidth,
  height: node.offsetHeight,
  name: node.dataset.motion ?? "",
});
const differs = (a: number, b: number) => Math.abs(a - b) >= 0.5;

export const animateLayout = (root: HTMLElement) => {
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  /** Each surface's size at rest. */
  const resting = new Map<HTMLElement, Size>();
  const running = new Map<HTMLElement, Animation>();
  let pointerDown = false;
  let resizedAt = 0;

  const stop = (node: HTMLElement) => {
    running.get(node)?.cancel();
    running.delete(node);
    node.removeAttribute("data-motion-busy");
  };

  const sync = (animate: boolean) => {
    const style = getComputedStyle(root);
    const value = style.getPropertyValue("--qa-motion").trim();
    // The minifier rewrites 260ms as .26s.
    const duration = parseFloat(value) * (value.endsWith("ms") ? 1 : 1000) || 0;
    const easing = style.getPropertyValue("--qa-ease").trim() || "ease";

    const replaced = new Map<string, Size>();
    for (const [node, size] of resting) {
      if (node.isConnected) continue;
      replaced.set(size.name, size);
      resting.delete(node);
      sizes.unobserve(node);
    }
    for (const node of root.querySelectorAll<HTMLElement>("[data-motion]")) {
      const shown = running.has(node) ? sizeOf(node) : undefined;
      stop(node);
      const now = sizeOf(node);
      if (!now.width && !now.height) {
        resting.delete(node);
        continue;
      }
      const from = shown ?? resting.get(node) ?? replaced.get(now.name);
      resting.set(node, now);
      sizes.observe(node);
      if (!animate || still.matches || !duration || !from) continue;
      const width = differs(from.width, now.width);
      const height = differs(from.height, now.height);
      if (!width && !height) continue;
      // A panel that scrolls keeps its scroll position; anything else is cut off without becoming scrollable.
      const overflow = getComputedStyle(node).overflowY === "visible" ? "clip" : "hidden";
      const frame = (size: Size): Keyframe => ({
        ...(width ? { width: `${size.width}px` } : {}),
        ...(height ? { height: `${size.height}px` } : {}),
        overflow,
      });
      const animation = node.animate([frame(from), frame(now)], { duration, easing });
      running.set(node, animation);
      node.setAttribute("data-motion-busy", "");
      const done = () => running.get(node) === animation && stop(node);
      animation.finished.then(done, done);
    }
  };

  // Every change in a frame shares one measure, run just before that frame paints.
  let frame = 0;
  let animateNext = true;
  const schedule = (animate: boolean) => {
    animateNext = frame ? animateNext && animate : animate;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      sync(animateNext);
    });
  };

  const changes = new MutationObserver((records) => {
    // The page overlay redraws constantly while picking, and React rewrites a textarea's text on every keystroke.
    const relevant = records.some(({ target }) => {
      if (target instanceof HTMLTextAreaElement) return false;
      const node = target instanceof Element ? target : target.parentElement;
      return target === root || Boolean(node?.closest("aside, [data-motion]"));
    });
    if (relevant) schedule(true);
  });
  changes.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden", "class"],
  });

  // Sizes also change with no DOM change, such as an image finishing loading. Dragging a resize handle or
  // the window follows the pointer instead of animating.
  const sizes = new ResizeObserver((entries) => {
    const changed = entries.some(({ target }) => {
      const node = target as HTMLElement;
      const rest = resting.get(node);
      return rest && !running.has(node) && (differs(rest.width, node.offsetWidth) || differs(rest.height, node.offsetHeight));
    });
    if (changed) schedule(!pointerDown && performance.now() - resizedAt > 200);
  });

  const controller = new AbortController();
  const { signal } = controller;
  addEventListener("resize", () => {
    resizedAt = performance.now();
    schedule(false);
  }, { signal });
  root.addEventListener("pointerdown", () => { pointerDown = true; }, { signal });
  for (const type of ["pointerup", "pointercancel"]) {
    addEventListener(type, () => { pointerDown = false; }, { signal });
  }

  sync(false);
  return () => {
    cancelAnimationFrame(frame);
    changes.disconnect();
    sizes.disconnect();
    controller.abort();
  };
};
