import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { appliesAt, breakpointAt, targetsOf, priorityNames, type Mark } from "@/widget/model";
import { noteParam, roundParam, type NoteDrawing, type RoundNote, type ViewedRound } from "@/widget/round-view";
import { RoundFrame } from "./RoundFrame";
import { RoundPins, type NumberedNote } from "./RoundPins";
import panel from "./ReviewPanel.module.scss";
import widget from "./Widget.module.scss";
import s from "./RoundView.module.scss";

const emptyMarks: Mark[] = [];

const groupNotes = (notes: NumberedNote[], sort: string, breakpoints: ViewedRound["breakpoints"]) => {
  if (sort === "round") return [{ label: "", items: notes }];
  const sizes = [...breakpoints].sort((a, b) => a.min - b.min);
  const groups = new Map<string, { label: string; rank: number; items: NumberedNote[] }>();
  for (const item of notes) {
    const { note } = item;
    let label: string = priorityNames[note.priority];
    let rank = Object.keys(priorityNames).indexOf(note.priority);
    if (sort === "breakpoint") {
      const targets = targetsOf(note);
      const applicable = sizes.filter((bp) => {
        const firstWidth = Math.ceil(Math.max(bp.min, targets.min ?? 0));
        return firstWidth < (bp.max ?? Infinity) && firstWidth <= (targets.max ?? Infinity) &&
          targets.breakpoints.includes(bp.id);
      });
      const unrestricted = targets.min === undefined && targets.max === undefined;
      label = applicable.length === sizes.length && unrestricted ? "All sizes" :
        applicable.map((bp) => bp.label).join(" + ") || "No matching breakpoint";
      rank = applicable.length === 1 ? sizes.indexOf(applicable[0]) : sizes.length + applicable.length;
    }
    const group = groups.get(label);
    if (group) group.items.push(item);
    else groups.set(label, { label, rank, items: [item] });
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank);
};

const reviewWidth = (note: RoundNote, data: ViewedRound, current: number, available: number) => {
  const valid = (width: number) => width > 0 && width <= available &&
    appliesAt(note, width, breakpointAt(data, width));
  const targets = targetsOf(note);
  const widths = [current, note.capture.viewport.width, available];
  for (const bp of data.breakpoints) {
    widths.push(Math.min(available, targets.max ?? available, Math.ceil(bp.max ?? Infinity) - 1));
  }
  return widths.find(valid);
};

const revealCapture = (target: Element, note: RoundNote, panel?: DOMRect) => {
  target.scrollIntoView({ block: "center", behavior: "instant" });
  const win = target.ownerDocument.defaultView;
  if (!win || note.capture.selector.endsWith("::backdrop")) return;

  const { point, rect } = note.capture;
  const fx = Math.max(0, Math.min(1, (point.x - rect.x) / (rect.width || 1)));
  const fy = Math.max(0, Math.min(1, (point.y - rect.y) / (rect.height || 1)));
  const offset = (left: number, top: number, width: number, height: number, bottomMargin: number) => {
    const box = target.getBoundingClientRect();
    const x = box.left + box.width * fx - left;
    const y = box.top + box.height * fy - top;
    return {
      left: x < 14 || x > width - 14 ? x - width / 2 : 0,
      top: y < 14 || y > height - bottomMargin ? y - height / 2 : 0,
      behavior: "instant" as const,
    };
  };
  // A tall section can intersect its scroll pane while the annotated point is clipped.
  for (let pane = target.parentElement; pane && pane !== target.ownerDocument.scrollingElement; pane = pane.parentElement) {
    if (pane.scrollHeight <= pane.clientHeight && pane.scrollWidth <= pane.clientWidth) continue;
    const box = pane.getBoundingClientRect();
    pane.scrollBy(offset(box.left + pane.clientLeft, box.top + pane.clientTop, pane.clientWidth, pane.clientHeight, 14));
  }
  const frame = win.frameElement?.getBoundingClientRect();
  const box = target.getBoundingClientRect();
  const pinX = box.left + box.width * fx + (frame?.left ?? 0);
  const overlapsPanel = panel && pinX >= panel.left - 14 && pinX <= panel.right + 14;
  const visibleHeight = overlapsPanel ? Math.min(win.innerHeight, panel.top - (frame?.top ?? 0)) : win.innerHeight;
  win.scrollBy(offset(0, 0, win.innerWidth, visibleHeight, 14));
};

const NoteRow = memo(({ item, selected, select }: {
  item: NumberedNote;
  selected: boolean;
  select: (item: NumberedNote) => void;
}) => {
  const { note, index } = item;
  return (
    <li className={s.row}>
      <button
        type="button"
        className={s.note}
        data-note={note.id}
        aria-pressed={selected}
        onClick={() => select(item)}
      >
        <span className={`${panel.number} ${widget[`priority_${note.priority}`]}`} title={`${priorityNames[note.priority]} priority`}>
          {index}
        </span>
        <span className={s.summary}>
          <span className={s.snippet}>{note.comment}</span>
          <span className={panel.draftPath}>{note.capture.path} · Captured on {note.capture.breakpoint.label}</span>
        </span>
        {note.done && <span className={s.done}>Done</span>}
      </button>
    </li>
  );
});

const RoundNotes = ({ data, round, studio, load }: {
  data: ViewedRound;
  round: string;
  studio: string;
  load: (query: URLSearchParams, signal: AbortSignal) => Promise<Response>;
}) => {
  const [available, setAvailable] = useState(innerWidth);
  const [frameFailed, setFrameFailed] = useState(false);
  const failFrame = useCallback(() => setFrameFailed(true), []);
  const [path, setPath] = useState(location.pathname);
  const [selection, setSelection] = useState(() => ({ width: innerWidth, id: new URLSearchParams(location.search).get(noteParam) }));
  const [drawing, setDrawing] = useState<{ note: string; marks: NoteDrawing }>();
  const [screenshot, setScreenshot] = useState<{ note: string; url: string }>();
  const [evidenceError, setEvidenceError] = useState(false);
  const [pinUnavailable, setPinUnavailable] = useState(false);
  const panelElement = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [sort, setSort] = useState("round");
  const lastJump = useRef<{ selection: typeof selection; target: Element } | null>(null);
  const notes = useMemo(() => data.notes.map((note, i) => ({ note, index: i + 1 })), [data.notes]);
  const groups = useMemo(() => groupNotes(notes, sort, data.breakpoints), [notes, sort, data.breakpoints]);
  const current = notes.find(({ note }) => note.id === selection.id);
  const pageNotes = useMemo(() => notes.filter(({ note }) => note.capture.path === path), [notes, path]);

  const note = current?.note;
  const width = note ? reviewWidth(note, data, Math.min(selection.width, available), available) : available;
  const needsFrame = width !== undefined && width < available;
  const unavailableFrame = needsFrame && frameFailed;
  const framed = needsFrame && !frameFailed;
  const size = width === undefined ? "" : breakpointAt(data, width).label + " · " + width + " px";
  const compact = !framed || available - width < 400;
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const resize = () => setAvailable(innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useEffect(() => {
    const syncPage = () => setPath(location.pathname);
    const timer = window.setInterval(syncPage, 250);
    return () => clearInterval(timer);
  }, []);

  const select = useCallback(({ note }: NumberedNote) => {
    try {
      const url = new URL(note.capture.url);
      if (url.origin === location.origin && url.pathname !== location.pathname) {
        url.searchParams.set(roundParam, round);
        url.searchParams.set(noteParam, note.id);
        location.assign(url.href);
        return;
      }
    } catch {
      // A missing preview URL shouldn't keep the comment from opening.
    }
    const next = reviewWidth(note, data, width ?? available, available);
    setFrameFailed(false);
    setOpen(true);
    setSelection({ id: note.id, width: next ?? available });
  }, [round, data, width, available]);
  const marks = note && drawing?.note === note.id ? drawing.marks : emptyMarks;
  const image = note && screenshot?.note === note.id ? screenshot.url : "";
  useEffect(() => {
    setDrawing(undefined);
    setScreenshot(undefined);
    setEvidenceError(false);
    if (!note) return;

    const controller = new AbortController();
    let picture = "";
    const { signal } = controller;
    const report = () => { if (!signal.aborted) setEvidenceError(true); };
    if (note.drawing && note.capture.path === path) {
      void load(new URLSearchParams({ drawing: note.id }), signal)
        .then((response) => response.json() as Promise<NoteDrawing>)
        .then((drawing) => { if (!signal.aborted) setDrawing({ note: note.id, marks: drawing }); })
        .catch(report);
    }
    if (note.image) {
      void load(new URLSearchParams({ image: note.id }), signal)
        .then((response) => response.blob())
        .then((blob) => {
          if (signal.aborted) return;
          picture = URL.createObjectURL(blob);
          setScreenshot({ note: note.id, url: picture });
        })
        .catch(report);
    }
    return () => {
      controller.abort();
      if (picture) URL.revokeObjectURL(picture);
    };
  }, [load, note, path]);

  useEffect(() => {
    if (!note || !open) return;
    const frame = requestAnimationFrame(() => {
      list.current?.querySelector<HTMLElement>(`[data-note="${note.id}"]`)?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [note, open, selection, sort]);

  const readyToJump = useCallback((target: Element | null) => {
    setPinUnavailable(!target);
    if (!target || (lastJump.current?.selection === selection && lastJump.current.target === target)) return;
    lastJump.current = { selection, target };
    if (note) revealCapture(target, note, panelElement.current?.getBoundingClientRect());
  }, [selection, note]);

  const pins = { pageNotes, breakpoints: data.breakpoints, selected: note, marks, onSelect: select, onTarget: readyToJump };
  const requiredSizes = note && targetsOf(note).breakpoints.map((id) => data.breakpoints.find((bp) => bp.id === id)?.label).join(" or ");
  return (
    <>
      {framed ? <RoundFrame width={width} src={location.href} sidePanel={!compact} pins={pins} onFailure={failFrame} /> : <RoundPins {...pins} />}
      {open ? (
        <section ref={panelElement} className={`${panel.panel} ${s.panel}`} aria-labelledby="qa-round-heading">
          <header className={panel.panelHead}>
            <h2 id="qa-round-heading">Round {data.number} <span className={s.count}>{notes.length} notes</span></h2>
            <a className={s.dashboard} href={studio + data.dashboard} aria-label="Open round in dashboard" title="Open round in dashboard">
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
            <button className={widget.iconButton} type="button" aria-label="Hide round notes" onClick={() => setOpen(false)}>
              <X size={16} aria-hidden="true" />
            </button>
          </header>
          <label className={s.sort}>
            Sort by
            <select value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
              <option value="round">Round order</option>
              <option value="priority">Priority</option>
              <option value="breakpoint">Breakpoint</option>
            </select>
          </label>
          <div className={panel.panelBody} ref={list}>
            {groups.map(({ label, items }) => <div key={label}>
              {label && <h3 className={s.group}>{label}</h3>}
              <ol className={panel.draftList} aria-label={label || "Round order"}>
                {items.map((item) => <NoteRow key={item.note.id} item={item} selected={item.note.id === selection.id} select={select} />)}
              </ol>
            </div>)}
          </div>
          {note && (
            <div className={s.detail} aria-label={`Comment ${current.index} details`}>
              <p className={s.comment}>{note.comment}</p>
              {width === undefined ? <p className={panel.draftPath}>This note applies to {requiredSizes}. {image ? "See the submitted screenshot below." : "Open on a wider screen to see its pin."}</p> :
                unavailableFrame ? <p className={panel.draftPath}>The preview couldn’t open at {width} px. Resize this window to that width to see the pin.</p> :
                <p className={panel.draftPath}>{size}</p>}
              {width !== undefined && !unavailableFrame && pinUnavailable && <p className={panel.draftPath}>Pin unavailable on this page or at this size.</p>}
              {note.video && <a href={note.video} target="_blank" rel="noopener noreferrer">Open recording</a>}
              {image && <a href={image} target="_blank" rel="noopener noreferrer" aria-label="Open submitted screenshot">
                <img src={image} alt="Submitted screenshot" />
              </a>}
              {evidenceError && <p className={panel.draftPath}>Some evidence couldn’t load.</p>}
            </div>
          )}
        </section>
      ) : (
        <button type="button" className={`${widget.launcher} ${s.launcher}`} data-compact={compact || undefined} onClick={() => setOpen(true)}>{current ? <><strong>Note {current.index}</strong><span>{current.note.comment}</span><small>{size || requiredSizes}</small></> : <>Round {data.number} notes</>}</button>
      )}
    </>
  );
};

export const RoundView = ({ round, studio, token }: { round: string; studio: string; token: string | null }) => {
  const [data, setData] = useState<ViewedRound | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async (query: URLSearchParams, signal: AbortSignal) => {
    const endpoint = new URL(`/api/round-view/${round}`, studio);
    endpoint.search = query.toString();
    const response = await fetch(endpoint, {
      headers: { Authorization: "Bearer " + token },
      credentials: "omit",
      signal,
    });
    if (!response.ok) throw new Error("Round request failed");
    return response;
  }, [round, studio, token]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const { signal } = controller;
    void load(new URLSearchParams(), signal)
      .then((response) => response.json() as Promise<ViewedRound>)
      .then((round) => { if (!signal.aborted) setData(round); })
      .catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [load, token]);

  if (data) return <RoundNotes data={data} round={round} studio={studio} load={load} />;
  return (
    <section className={`${panel.panel} ${s.panel}`} aria-label="Round notes">
      <div className={panel.panelBody} role="status">
        {failed || token === "" ? <p>Round notes couldn’t load. <a href={studio + "/dashboard"}>Open the dashboard</a> to try again.</p> :
          <p>Loading round notes…</p>}
      </div>
    </section>
  );
};
