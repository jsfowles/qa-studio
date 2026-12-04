"use client";
import { Check, ChevronRight, Copy, FileText, Image as ImageIcon, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ScreenshotInfo } from "@/server/dashboard";
import { handoffPreview, handoffText } from "@/app/dashboard/actions";
import { splitComment } from "@/app/dashboard/format";
import s from "./HandoffPreview.module.scss";

type Kind = "Prompt" | "JSON";
type Preview = Awaited<ReturnType<typeof handoffPreview>>;
type Line = { depth: number; node: ReactNode; fold?: string; folded?: boolean };
const foldName = (path: string) =>
  path === "project" ? "Project" : `Comment ${Number(path.split(".").at(-1)) + 1}`;

const isScreenshot = (v: unknown): v is ScreenshotInfo =>
  typeof v === "object" && v !== null && "bytes" in v && "type" in v;
const size = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
const Chip = ({ info }: { info: ScreenshotInfo }) => (
  <span className={s.chip}>
    <ImageIcon />
    {info.type} · {size(info.bytes)}
  </span>
);
const scalar = (v: unknown) =>
  typeof v === "string" ? (
    <span className={s.string}>{JSON.stringify(v)}</span>
  ) : typeof v === "number" ? (
    <span className={s.number}>{v}</span>
  ) : (
    <span className={s.literal}>{String(v)}</span>
  );

// A one-line stand-in for the project and for each comment while folded.
const summary = (path: string, v: Record<string, unknown>) => {
  if (path === "project")
    return (
      <>
        <i className={s.mark} />
        project · {String(v.id)}
        {v.pr ? ` · PR #${v.pr}` : ""}
      </>
    );
  const item = path.match(/^batch\.annotations\.(\d+)$/);
  if (!item) return null;
  return (
    <>
      <i className={s.mark} data-priority={String(v.priority)} />
      <span className={s.summaryText}>
        {Number(item[1]) + 1} · {String(v.priority)} · {splitComment(String(v.comment)).title}
      </span>
      {isScreenshot(v.screenshot) && <Chip info={v.screenshot} />}
    </>
  );
};

const toLines = (v: unknown, folds: Set<string>, depth = 0, key?: string, comma = false, path = ""): Line[] => {
  const label = key === undefined ? null : <span className={s.key}>{JSON.stringify(key)}: </span>;
  const end = comma ? "," : "";
  if (key === "screenshot" && isScreenshot(v)) return [{ depth, node: <>{label}<Chip info={v} />{end}</> }];
  if (typeof v !== "object" || v === null) return [{ depth, node: <>{label}{scalar(v)}{end}</> }];
  const short = Array.isArray(v) ? null : summary(path, v as Record<string, unknown>);
  if (short && folds.has(path))
    return [{ depth, fold: path, folded: true, node: <>{label}<span className={s.summary}>{"{"} {short} {"}"}</span>{end}</> }];
  const entries: [string, unknown][] = Array.isArray(v) ? v.map((x, i) => [String(i), x]) : Object.entries(v);
  const [open, close] = Array.isArray(v) ? ["[", "]"] : ["{", "}"];
  if (!entries.length) return [{ depth, node: <>{label}{open + close}{end}</> }];
  return [
    { depth, fold: short ? path : undefined, node: <>{label}{open}</> },
    ...entries.flatMap(([k, x], i) =>
      toLines(x, folds, depth + 1, Array.isArray(v) ? undefined : k, i < entries.length - 1, path ? `${path}.${k}` : k)
    ),
    { depth, node: <>{close}{end}</> },
  ];
};

/** Copies text that is still loading. The clipboard write starts during the click, which Safari requires. */
export const copyHandoff = async (kind: Kind, data: ReturnType<typeof handoffText>) => {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    const blob = data.then(({ text }) => new Blob([text], { type: "text/plain" }));
    await Promise.all([blob, navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })])]);
  } else {
    const { text } = await data;
    await navigator.clipboard.writeText(text);
  }
  return (await data).imagesOmitted ? "JSON copied without images. Copy each comment to include its image." : `${kind} copied`;
};

/** The round's prompt and JSON, or one comment's when `comment` is given. */
export const HandoffPreview = ({
  id,
  number,
  meta,
  comment,
  onClose,
  renderTrigger,
}: {
  id: string;
  number: number;
  meta: ReactNode;
} & (
  | { comment: { id: string; n: number }; renderTrigger?: never; onClose?: never }
  | { comment?: never; renderTrigger: (open: () => void) => ReactNode; onClose: () => void }
)) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [tab, setTab] = useState<Kind>("Prompt");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState(false);
  const [folds, setFolds] = useState(new Set<string>());
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const open = async () => {
    dialog.current?.showModal();
    if (preview) return;
    setFailed(false);
    try {
      const loaded = await handoffPreview(id, comment?.id);
      const comments = "batch" in loaded.json ? loaded.json.batch.annotations : [];
      setFolds(new Set(comments.map((_, i) => `batch.annotations.${i}`).slice(1)));
      setPreview(loaded);
    } catch {
      setFailed(true);
    }
  };

  const copy = async (kind: Kind) => {
    setBusy(true);
    try {
      setStatus(await copyHandoff(kind, handoffText(id, kind, comment?.id)));
    } catch {
      setStatus("Copy failed. Try again.");
    } finally {
      setBusy(false);
    }
  };

  // Light dismiss where the browser doesn't support closedby.
  useEffect(() => {
    const el = dialog.current;
    if (!el || "closedBy" in HTMLDialogElement.prototype) return;
    const outside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressed = false;
    const down = (e: PointerEvent) => (pressed = outside(e));
    const up = (e: PointerEvent) => pressed && outside(e) && el.close();
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointerup", up);
    };
  }, []);

  const toggle = (path: string) =>
    setFolds((all) => {
      const next = new Set(all);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const json = preview && (
      <div className={s.code} data-numbered="true">
        {toLines(preview.json, folds).map((line, i) => (
          <div key={i} className={s.line} style={{ "--depth": line.depth } as CSSProperties}>
            {line.fold ? (
              <button
                type="button"
                className={s.fold}
                aria-expanded={!line.folded}
                aria-label={foldName(line.fold)}
                onClick={() => toggle(line.fold!)}
              >
                <ChevronRight />
              </button>
            ) : null}
            {line.node}
          </div>
        ))}
      </div>
    );

  const copied = status.startsWith(`${tab} copied`);

  return (
    <>
      {comment ? (
        <button
          type="button"
          className={s.peek}
          onClick={open}
          aria-label={`Show the prompt for comment ${comment.n}`}
          title="Show the prompt for this comment"
        >
          <FileText aria-hidden="true" />
        </button>
      ) : renderTrigger(open)}
      <dialog ref={dialog} className={s.sheet} aria-labelledby={title} closedby="any" onClose={onClose}>
        <header className={s.head}>
          <div>
            <h1 id={title}>{comment ? `Comment ${comment.n} · Round ${number}` : `Hand off round ${number}`}</h1>
            <p>{meta}</p>
          </div>
          <form method="dialog">
            <button className={s.close} aria-label="Close">
              <X />
            </button>
          </form>
        </header>
        <div className={s.toolbar}>
          <div className={s.tabs} role="group" aria-label="Show">
            {(["Prompt", "JSON"] as const).map((kind) => (
              <button key={kind} type="button" aria-pressed={tab === kind} onClick={() => setTab(kind)}>
                {kind}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={s.copy}
            data-copied={copied}
            disabled={busy || !preview}
            onClick={() => copy(tab)}
          >
            {copied ? <Check /> : <Copy />}
            {copied ? "Copied" : `Copy ${tab === "Prompt" ? "prompt" : "JSON"}`}
          </button>
        </div>
        <div className={s.body}>
          {failed ? (
            <p className={s.error}>Couldn’t load the preview. Close it and try again.</p>
          ) : !preview ? (
            <p className={s.loading}>Loading…</p>
          ) : tab === "Prompt" ? (
            <section className={s.instructions}>
              <h2>Instructions</h2>
              <pre>{preview.prompt}</pre>
            </section>
          ) : (
            json
          )}
        </div>
        <footer className={s.foot}>
          <span aria-live="polite">
            {status}
          </span>
          <span>Images show as chips here and copy in full</span>
        </footer>
      </dialog>
    </>
  );
};
