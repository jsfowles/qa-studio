import { useEffect, useMemo, useRef, useState } from "react";
import { backdropSuffix, pinPosition, placeMark, resolve, short, targetBox } from "@/widget/capture";
import { appliesAt, breakpointAt, priorityNames, type Mark } from "@/widget/model";
import type { RoundNote, ViewedRound } from "@/widget/round-view";
import { MarkShape } from "./Marks";
import overlay from "./PageOverlay.module.scss";
import widget from "./Widget.module.scss";
import viewer from "./RoundView.module.scss";

export type NumberedNote = { note: RoundNote; index: number };
type Pin = NumberedNote & { position: NonNullable<ReturnType<typeof pinPosition>> };
const readView = () => ({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY });

const roundTarget = (selector: string) =>
  resolve(selector.endsWith(backdropSuffix) ? selector.slice(0, -backdropSuffix.length) : selector);

export const RoundPins = ({
  pageNotes, breakpoints, selected, marks, onSelect, onTarget,
}: {
  pageNotes: NumberedNote[];
  breakpoints: ViewedRound["breakpoints"];
  selected?: RoundNote;
  marks: Mark[];
  onSelect: (note: NumberedNote) => void;
  onTarget: (target: Element | null) => void;
}) => {
  const [view, setView] = useState(readView);
  const [pins, setPins] = useState<Pin[]>([]);
  const openedDialog = useRef<HTMLDialogElement | null>(null);
  const handledSelection = useRef<typeof onTarget | null>(null);
  const selectedId = selected?.id;
  const breakpoint = useMemo(() => breakpointAt({ breakpoints }, view.width), [breakpoints, view.width]);
  const applicable = useMemo(() => pageNotes.filter(({ note }) =>
    appliesAt(note, view.width, breakpoint),
  ), [pageNotes, view.width, breakpoint]);

  useEffect(() => () => {
    openedDialog.current?.requestClose?.();
  }, []);

  useEffect(() => {
    let frame = 0;
    let needsScan = true;
    const chosen = selected && applicable.find(({ note }) => note.id === selected.id)?.note.capture.selector;
    let chosenElement: Element | null = null;
    let requestedClose = false;
    let lastJumpTarget: Element | null | undefined;
    const groups = new Map<string, NumberedNote[]>();
    for (const item of applicable) {
      const selector = item.note.capture.selector;
      const group = groups.get(selector);
      if (group) group.push(item);
      else groups.set(selector, [item]);
    }
    const byElement = new Map<Element, string[]>();
    const close = new Set<Element>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) close.add(entry.target);
        else close.delete(entry.target);
      }
      schedule();
    });
    const scan = () => {
      observer.disconnect();
      byElement.clear();
      close.clear();
      chosenElement = null;
      for (const selector of groups.keys()) {
        const element = roundTarget(selector);
        if (!element) continue;
        if (selector === chosen) chosenElement = element;
        const existing = byElement.get(element);
        if (existing) existing.push(selector);
        else {
          byElement.set(element, [selector]);
          observer.observe(element);
        }
      }
      // onTarget belongs to the current selection, including an explicit reselect.
      if (chosenElement && handledSelection.current !== onTarget) {
        const dialog = chosenElement.closest<HTMLDialogElement>("dialog");
        const previous = openedDialog.current;
        if (previous && previous !== dialog && previous.open) {
          if (!requestedClose) previous.requestClose?.();
          requestedClose = true;
          if (previous.open) return;
        }
        if (dialog && !dialog.open && !dialog.hasAttribute("popover") &&
          !document.querySelector("dialog:modal")) {
          dialog.showModal();
          openedDialog.current = dialog;
          dialog.addEventListener("close", () => {
            if (!dialog.open && openedDialog.current === dialog) openedDialog.current = null;
          }, { once: true });
        }
        if (!dialog || dialog.open) handledSelection.current = onTarget;
      }
    };
    const update = () => {
      frame = 0;
      if (needsScan) {
        needsScan = false;
        scan();
      }
      const viewport = readView();
      const next: Pin[] = [];
      for (const element of close) {
        for (const selector of byElement.get(element) ?? []) {
          const box = targetBox(selector);
          if (!box) continue;
          for (const item of groups.get(selector) ?? []) {
            const position = pinPosition(item.note.capture, box, viewport);
            if (position) next.push({ ...item, position });
          }
        }
      }
      setView(viewport);
      setPins(next);
      const ready = Boolean(chosen && chosenElement && targetBox(chosen));
      const jumpTarget = ready ? chosenElement : null;
      if (selected && jumpTarget !== lastJumpTarget) onTarget(jumpTarget);
      lastJumpTarget = jumpTarget;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const rescan = () => {
      needsScan = true;
      schedule();
    };
    const mutations = new MutationObserver((entries) => {
      // Re-resolve replaced targets without running a fresh selector scan during scrolling.
      if (entries.some((entry) => entry.type === "childList" || entry.attributeName === "id" ||
        entry.attributeName === "class" || entry.attributeName === "open")) rescan();
      else schedule();
    });
    mutations.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "id", "style", "hidden", "open", "src"],
    });
    const resize = new ResizeObserver(schedule);
    resize.observe(document.documentElement);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    schedule();
    return () => {
      observer.disconnect();
      mutations.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      cancelAnimationFrame(frame);
    };
  }, [applicable, onTarget, selected]);

  return (
    <>
      {pins.map(({ note, index, position }) => (
        <button
          key={note.id}
          type="button"
          className={`${overlay.pin} ${viewer.pin} ${widget[`priority_${note.priority}`]}`}
          aria-pressed={note.id === selectedId}
          data-dimmed={selectedId && note.id !== selectedId ? "" : undefined}
          style={position}
          aria-label={`Comment ${index}, ${priorityNames[note.priority]} priority: ${short(note.comment, 70)}`}
          onClick={() => onSelect({ note, index })}
        >{index}</button>
      ))}
      {selected && marks.length > 0 && appliesAt(selected, view.width, breakpoint) &&
        applicable.some(({ note }) => note.id === selectedId) && (
        <svg data-qa-overlay className={overlay.pageLayer} aria-hidden="true">
          {marks.map((mark) => {
            const placed = placeMark(mark, selected);
            return placed ? <MarkShape key={mark.id} mark={placed} offset={view} /> : null;
          })}
        </svg>
      )}
    </>
  );
};
