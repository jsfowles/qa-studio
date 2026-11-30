/**
 * Animates layout changes inside the widget without the components taking part.
 *
 * Elements opt in with `data-motion`:
 * - "surface": a fixed card or capsule. Its width and height animate, and it fades in and out.
 * - "item": a child of a surface. It slides to its new place and fades in and out. Items do not nest.
 * Surfaces that replace each other share a `data-motion-key`, so the new one grows from the old one's size.
 *
 * Each change is measured after the DOM has updated, then played from where things were to where they are.
 */

type Box = { left: number; top: number; width: number; height: number };
type Seen = {
  kind: "surface" | "item";
  key: string | null;
  /** The resting box, with no animation applied. */
  box: Box;
  /** For an item, the scroll position of each scrolled panel around it when the box was measured. */
  scrolls: Map<Element, number> | null;
  parent: Element | null;
  surface: Element | null;
};
type Run = { animation: Animation; frames: Keyframe[]; options: KeyframeAnimationOptions };
type Timing = { duration: number; fast: number; easing: string };

const differs = (a: number, b: number) => Math.abs(a - b) >= 0.5;
const sameSize = (a: Box, b: Box) => !differs(a.width, b.width) && !differs(a.height, b.height);
const samePlace = (a: Box, b: Box) => !differs(a.left, b.left) && !differs(a.top, b.top);
const inside = (inner: Box, outer: Box) =>
  inner.left >= outer.left - 1 && inner.top >= outer.top - 1 &&
  inner.left + inner.width <= outer.left + outer.width + 1 &&
  inner.top + inner.height <= outer.top + outer.height + 1;

export const animateLayout = (root: HTMLElement) => {
  const scope = root.getRootNode() as ShadowRoot;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const seen = new Map<Element, Seen>();
  const sizing = new Map<Element, Run>();
  const sliding = new Map<Element, Run>();
  const rising = new Map<Element, Animation>();
  const appearing = new Map<Element, Animation>();
  /** The latest scroll position of every panel that has scrolled. */
  const scrolled = new Map<Element, number>();
  /**
   * Scroll positions as they were when the DOM changed. A change that shortens a list makes the browser clamp
   * its scroll before the next measure, and the old boxes belong to the position from before that.
   */
  let scrolledAtChange: Map<Element, number> | null = null;
  const ghosts = document.createElement("div");
  ghosts.className = root.className;
  ghosts.inert = true;
  ghosts.setAttribute("aria-hidden", "true");
  scope.append(ghosts);

  let pointerDown = false;
  let resizedAt = 0;

  const timing = (): Timing => {
    const style = getComputedStyle(root);
    // The production minifier rewrites 260ms as .26s, so read the unit.
    const ms = (name: string) => {
      const value = style.getPropertyValue(name).trim();
      const number = parseFloat(value) || 0;
      return value.endsWith("ms") ? number : value.endsWith("s") ? number * 1000 : number;
    };
    return {
      duration: ms("--qa-motion"),
      fast: ms("--qa-motion-fast"),
      easing: style.getPropertyValue("--qa-ease").trim() || "ease",
    };
  };

  const surfaceOf = (node: Element) => node.closest('[data-motion="surface"]');

  /**
   * The element's resting box on screen: without the small rise a surface plays as it fades in, and without
   * the press scale on a button, which would otherwise read as the button having moved.
   */
  const boxOf = (node: Element): Box | null => {
    if (!node.isConnected || !node.getClientRects().length) return null;
    let { left, top, width, height } = node.getBoundingClientRect();
    if (node.localName === "button") {
      const scale = parseFloat(getComputedStyle(node).scale);
      if (scale && scale !== 1) {
        const cx = left + width / 2;
        const cy = top + height / 2;
        width /= scale;
        height /= scale;
        left = cx - width / 2;
        top = cy - height / 2;
      }
    }
    const lifted = rising.size ? surfaceOf(node) : null;
    const rise = lifted && rising.has(lifted) ? parseFloat(getComputedStyle(lifted).translate.split(" ")[1]) || 0 : 0;
    return { left, top: top - rise, width, height };
  };

  const measure = (node: Element): Seen | null => {
    const box = boxOf(node);
    if (!box) return null;
    const kind = node.getAttribute("data-motion") === "surface" ? "surface" : "item";
    let scrolls: Map<Element, number> | null = null;
    if (kind === "item") {
      for (const [scroller, top] of scrolled) {
        if (scroller.contains(node)) (scrolls ??= new Map()).set(scroller, top);
      }
    }
    return {
      kind,
      key: node.getAttribute("data-motion-key"),
      box,
      scrolls,
      parent: node.parentElement,
      surface: kind === "item" ? surfaceOf(node) : null,
    };
  };

  /** Where an item sat just before this change: its measured box, moved by any scrolling since. */
  const scrolledBox = (was: Seen, scrolls: Map<Element, number>): Box => {
    let shift = 0;
    for (const [scroller, top] of scrolls) {
      // A panel first scrolled after this box was measured started at the top.
      const from = was.scrolls?.get(scroller) ?? (was.parent && scroller.contains(was.parent) ? 0 : null);
      if (from !== null) shift += top - from;
    }
    return shift ? { ...was.box, top: was.box.top - shift } : was.box;
  };

  const play = (
    running: Map<Element, Run>,
    node: Element,
    frames: Keyframe[],
    options: KeyframeAnimationOptions,
    at = 0,
  ) => {
    const animation = node.animate(frames, options);
    animation.currentTime = at;
    running.set(node, { animation, frames, options });
    if (running === sizing) node.setAttribute("data-motion-busy", "");
    const done = () => {
      if (running.get(node)?.animation !== animation) return;
      running.delete(node);
      if (running === sizing) node.removeAttribute("data-motion-busy");
    };
    animation.finished.then(done, done);
  };

  /** Stops every size and slide animation so resting boxes can be measured, and returns what was playing. */
  const pause = (running: Map<Element, Run>) => {
    const paused = new Map<Element, Run & { at: number }>();
    for (const [node, run] of running) {
      paused.set(node, { ...run, at: Number(run.animation.currentTime) || 0 });
      run.animation.cancel();
      if (running === sizing) node.removeAttribute("data-motion-busy");
    }
    running.clear();
    return paused;
  };

  const fadeIn = (node: Element, now: Seen, time: Timing, replacing: boolean) => {
    const rise = !still.matches && !replacing && now.kind === "surface";
    const animation = node.animate(
      [{ opacity: 0, ...(rise ? { translate: "0 8px" } : {}) }, { opacity: 1 }],
      { duration: replacing || still.matches ? time.fast : time.duration, easing: time.easing },
    );
    appearing.set(node, animation);
    if (rise) rising.set(node, animation);
    const done = () => {
      if (appearing.get(node) === animation) appearing.delete(node);
      if (rising.get(node) === animation) rising.delete(node);
    };
    animation.finished.then(done, done);
  };

  /** How opaque an element was when it left: less than fully if it was still fading in. */
  const opacityOf = (node: Element) => {
    const fade = appearing.get(node);
    const progress = fade?.playState === "running" ? fade.effect?.getComputedTiming().progress : null;
    return typeof progress === "number" ? progress : 1;
  };

  /** Leaves a fading copy where an element used to be, since the real one is already gone or hidden. */
  const leaveGhost = (node: Element, was: Seen, time: Timing, replaced: boolean) => {
    const copy = node.cloneNode(true) as HTMLElement;
    for (const part of [copy, ...copy.querySelectorAll<HTMLElement>("[id], [data-motion]")]) {
      part.removeAttribute("id");
      part.removeAttribute("data-motion");
    }
    copy.removeAttribute("hidden");
    const place = (target: HTMLElement) => {
      Object.assign(target.style, {
        position: "fixed",
        inset: "auto",
        left: `${was.box.left}px`,
        top: `${was.box.top}px`,
        width: `${was.box.width}px`,
        height: `${was.box.height}px`,
        margin: "0",
        pointerEvents: "none",
      });
    };
    let ghost = copy;
    if (was.kind === "item" && was.parent) {
      // Styles written against the parent, such as list rows, still apply inside a bare copy of it.
      ghost = was.parent.cloneNode(false) as HTMLElement;
      for (const name of ["id", "hidden", "data-motion"]) ghost.removeAttribute(name);
      place(ghost);
      Object.assign(ghost.style, {
        display: "block",
        padding: "0",
        border: "0",
        background: "none",
        boxShadow: "none",
        backdropFilter: "none",
        webkitBackdropFilter: "none",
        overflow: "visible",
      });
      Object.assign(copy.style, { width: "100%", height: "100%", margin: "0" });
      ghost.append(copy);
    } else {
      place(copy);
    }
    // A fading copy skips the blur: it is gone in a moment, and a second blurred layer doubles the GPU cost.
    Object.assign(copy.style, { backdropFilter: "none", webkitBackdropFilter: "none" });
    ghosts.append(ghost);
    if (scrolled.size) {
      const originals = [node, ...node.querySelectorAll("*")];
      const copies = [copy, ...copy.querySelectorAll("*")];
      for (const [scroller, top] of scrolled) {
        const at = node.contains(scroller) ? originals.indexOf(scroller) : -1;
        if (at >= 0) copies[at].scrollTop = top;
      }
    }
    const sink = !still.matches && !replaced && was.kind === "surface";
    const from = opacityOf(node);
    const fade = ghost.animate(
      [{ opacity: from }, { opacity: 0, ...(sink ? { translate: "0 8px" } : {}) }],
      {
        duration: (replaced || still.matches ? time.fast : time.duration * 0.6) * from,
        easing: time.easing,
        fill: "forwards",
      },
    );
    const clear = () => ghost.remove();
    fade.finished.then(clear, clear);
  };

  const sync = (animate: boolean) => {
    const time = timing();
    const fading = animate && time.duration > 0;
    const moving = fading && !still.matches;

    // Where things appear to be right now: mid-flight for anything animating, at rest otherwise.
    const scrollsBefore = new Map(scrolledAtChange ?? scrolled);
    scrolledAtChange = null;
    const visible = new Map<Element, Box>();
    const resting = new Set<Element>();
    for (const [node, was] of seen) {
      const live = sizing.has(node) || sliding.has(node) ? boxOf(node) : null;
      if (!live && was.kind === "item") resting.add(node);
      visible.set(node, live ?? (was.kind === "item" ? scrolledBox(was, scrollsBefore) : was.box));
    }
    const pausedSizes = pause(sizing);
    const pausedSlides = pause(sliding);

    // The new boxes are read against the scroll positions they actually have now.
    for (const scroller of scrolled.keys()) {
      if (scroller.isConnected) scrolled.set(scroller, scroller.scrollTop);
    }
    // A panel that jumped to a new scroll position as part of this change (to show a focused control, or
    // because its list got shorter) jumps instantly, as scrolling always does. Only the layout change moves.
    for (const node of resting) {
      const anchor = node.isConnected ? node : seen.get(node)?.parent;
      let jump = 0;
      for (const [scroller, top] of scrolled) {
        if (anchor && scroller.contains(anchor)) jump += (scrollsBefore.get(scroller) ?? 0) - top;
      }
      const box = visible.get(node);
      if (jump && box) visible.set(node, { ...box, top: box.top + jump });
    }
    const after = new Map<Element, Seen>();
    for (const node of root.querySelectorAll("[data-motion]")) {
      const now = measure(node);
      if (!now) continue;
      after.set(node, now);
      if (now.kind === "surface") sizes.observe(node);
    }
    for (const node of seen.keys()) {
      if (!node.isConnected) sizes.unobserve(node);
    }

    const left = [...seen].filter(([node]) => !after.has(node));
    const leaving = new Set(left.map(([node]) => node));
    const arriving = new Set([...after.keys()].filter((node) => !seen.has(node)));
    const replacedBy = new Map<string, Box>();

    if (fading) {
      for (const [node, was] of left) {
        // A surface takes its items with it, and an item scrolled out of its surface was never in view.
        if (was.surface && leaving.has(was.surface)) continue;
        const box = visible.get(node) ?? was.box;
        const frame = was.surface && seen.get(was.surface)?.box;
        if (frame && !inside(box, frame)) continue;
        const replaced = was.key !== null && [...arriving].some((other) => after.get(other)?.key === was.key);
        if (replaced) replacedBy.set(was.key!, box);
        leaveGhost(node, { ...was, box }, time, replaced);
      }
      for (const node of arriving) {
        const now = after.get(node)!;
        if (now.surface && arriving.has(now.surface)) continue;
        fadeIn(node, now, time, now.key !== null && replacedBy.has(now.key));
      }
    }

    if (moving) {
      const slides: Element[] = [];
      for (const [node, now] of after) {
        const rest = seen.get(node)?.box;
        if (now.kind === "item") {
          const paused = pausedSlides.get(node);
          if (rest && samePlace(rest, now.box)) {
            if (paused) play(sliding, node, paused.frames, paused.options, paused.at);
          } else if (rest) {
            slides.push(node);
          }
          continue;
        }
        const paused = pausedSizes.get(node);
        if (rest && sameSize(rest, now.box)) {
          if (paused) play(sizing, node, paused.frames, paused.options, paused.at);
          continue;
        }
        const from = visible.get(node) ?? (now.key !== null ? replacedBy.get(now.key) : undefined);
        if (!from || sameSize(from, now.box)) continue;
        // A panel that scrolls keeps its scroll position; anything else is cut off without becoming scrollable.
        const overflow = getComputedStyle(node).overflowY === "visible" ? "clip" : "hidden";
        const frame = (box: Box): Keyframe => ({
          ...(differs(from.width, now.box.width) ? { width: `${box.width}px` } : {}),
          ...(differs(from.height, now.box.height) ? { height: `${box.height}px` } : {}),
          overflow,
        });
        play(sizing, node, [frame(from), frame(now.box)], { duration: time.duration, easing: time.easing });
      }
      // An item's layout already follows its surface as that resizes, so slide it only by what is left over.
      for (const node of slides) {
        const from = visible.get(node);
        const start = boxOf(node);
        if (!from || !start || samePlace(from, start)) continue;
        play(
          sliding,
          node,
          [{ translate: `${from.left - start.left}px ${from.top - start.top}px` }, { translate: "0 0" }],
          { duration: time.duration, easing: time.easing },
        );
      }
    }

    seen.clear();
    for (const [node, now] of after) seen.set(node, now);
    for (const scroller of scrolled.keys()) {
      if (!scroller.isConnected) scrolled.delete(scroller);
    }
  };

  // Every trigger in a frame shares one measure, run just before that frame paints. Reading layout there
  // costs nothing extra, where reading it straight after each change would force a layout per change.
  let frame = 0;
  let pending: boolean | null = null;
  const schedule = (animate: boolean) => {
    pending = pending === null ? animate : pending && animate;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const animateNext = pending ?? false;
      pending = null;
      sync(animateNext);
    });
  };

  const changes = new MutationObserver((records) => {
    // The page overlay redraws constantly while picking; only the toolbar, panels and launcher lay out here.
    // React rewrites a textarea's text node on every keystroke, which changes no layout.
    const relevant = records.some(({ target }) => {
      if (target instanceof HTMLTextAreaElement) return false;
      const node = target instanceof Element ? target : target.parentElement;
      return target === root || Boolean(node?.closest("aside, [data-motion]"));
    });
    if (!relevant) return;
    scrolledAtChange ??= new Map(scrolled);
    schedule(true);
  });
  changes.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden", "class", "inert", "disabled", "aria-pressed", "aria-expanded"],
  });

  // Sizes can also change with no DOM change, such as an image finishing loading. Measuring waits for the
  // next frame, because starting a size animation inside the observer's callback would resize again in its loop.
  const sizes = new ResizeObserver((entries) => {
    const changed = entries.some(({ target }) => {
      const rest = seen.get(target)?.box;
      const now = sizing.has(target) ? null : boxOf(target);
      return rest && now && !sameSize(rest, now);
    });
    if (changed) schedule(!pointerDown && performance.now() - resizedAt > 200);
  });

  const controller = new AbortController();
  const { signal } = controller;
  addEventListener("resize", () => {
    resizedAt = performance.now();
    schedule(false);
  }, { signal });
  scope.addEventListener("pointerdown", () => { pointerDown = true; }, { signal });
  // Scrolling a panel moves its items without any change the observers see. Only the offset is noted here;
  // the next measure shifts the old boxes by it, so scrolling itself never measures anything.
  scope.addEventListener("scroll", ({ target }) => {
    if (target instanceof Element) scrolled.set(target, target.scrollTop);
  }, { capture: true, passive: true, signal });
  for (const type of ["pointerup", "pointercancel"]) {
    addEventListener(type, () => { pointerDown = false; }, { signal });
  }

  sync(false);
  return () => {
    cancelAnimationFrame(frame);
    changes.disconnect();
    sizes.disconnect();
    controller.abort();
    ghosts.remove();
  };
};
