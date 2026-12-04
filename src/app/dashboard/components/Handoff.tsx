"use client";
import { Check, Clipboard, Ellipsis } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { handoffText, markHandedOff } from "@/app/dashboard/actions";
import { day } from "@/app/dashboard/format";
import { HandoffPreview, copyHandoff } from "./HandoffPreview";
import s from "./Handoff.module.scss";

export const Handoff = ({
  id,
  number,
  handed,
  handedAt,
  verified,
  priorities,
  meta,
}: {
  id: string;
  number: number;
  handed: boolean;
  handedAt?: string | null;
  verified: number;
  priorities: Record<"high" | "medium" | "low", number>;
  meta: ReactNode;
}) => {
  const title = useId();
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const prompt = useRef<HTMLButtonElement>(null);
  const show = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const copied = notice?.text === "Prompt copied";
  const { high, medium, low } = priorities;
  const open = high + medium + low;
  const segments = Object.entries({ ...(handed && { verified }), high, medium, low }).filter(([, count]) => count > 0);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setNotice(undefined), 2400);
    return () => window.clearTimeout(timer);
  }, [copied, notice]);

  useEffect(() => {
    const desktop = window.matchMedia("(width >= 600px)");
    const close = () => {
      if (!desktop.matches || !menu.current?.matches(":popover-open")) return;
      menu.current.hidePopover();
      prompt.current?.focus();
    };
    desktop.addEventListener("change", close);
    return () => desktop.removeEventListener("change", close);
  }, []);

  const dismissOptions = () => {
    if (!menu.current?.matches(":popover-open")) return;
    menu.current.hidePopover();
    more.current?.focus();
  };
  const restorePreviewFocus = () => {
    const trigger = more.current?.getClientRects().length ? more.current : show.current;
    trigger?.focus();
  };
  const copy = async (kind: "JSON" | "Prompt") => {
    if (busy) return;
    dismissOptions();
    setBusy(true);
    setNotice(undefined);
    try {
      setNotice({ text: await copyHandoff(kind, handoffText(id, kind)) });
    } catch {
      setNotice({ text: "Couldn’t copy. Show prompt to copy it by hand.", error: true });
    } finally {
      setBusy(false);
    }
  };
  const confirmHandoff = async (button: HTMLButtonElement) => {
    if (busy) return;
    const focused = button === document.activeElement;
    setBusy(true);
    setNotice(undefined);
    try {
      await markHandedOff(id);
      if (focused && (document.activeElement === button || document.activeElement === document.body)) {
        prompt.current?.focus();
      }
    } catch {
      setNotice({ text: "Couldn’t mark this round done. Try again.", error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside className={s.panel} aria-labelledby={title} data-handed={handed}>
      <header className={s.header}>
        <h2 id={title}>Hand off</h2>
        <span className={s.dockCount}><b>{open} open</b> · <span>{high} high</span></span>
        <span className={s.badge}>{handed ? "Done" : "To review"}</span>
      </header>
      {handed && (
        <p className={s.outcome}>
          <Check aria-hidden="true" />Marked done
          {handedAt && <time dateTime={new Date(handedAt).toISOString()}>{day(handedAt)}</time>}
        </p>
      )}
      <div className={s.stats}>
        {segments.length > 0 && (
          <div className={s.bar} role="img" aria-label={segments.map(([name, count]) => `${count} ${name}`).join(", ")}>
            {segments.map(([name, count]) => <i key={name} data-priority={name} style={{ flex: count }} />)}
          </div>
        )}
        <div className={s.counts}>
          <b>{handed ? `${verified} of ${verified + open} verified` : `${open} open`}</b>
          {open === 0 ? <span>Nothing open</span> : handed ? (
            high === open ? <span className={s.stillOpen}><i aria-hidden="true" />{high} high still open</span> : (
              <span>{open} open{high > 0 && <> · <span className={s.high}>{high} high</span></>}</span>
            )
          ) : (
            <span><span className={s.high}>{high} high</span> · {medium} med · {low} low</span>
          )}
        </div>
      </div>
      {handed && open > 0 && <p className={s.help}>Copy the prompt again and ask your agent to focus on open comments.</p>}
      <div className={s.buttons}>
        <button type="button" ref={prompt} className={s.copy} data-copied={copied} aria-disabled={busy} onClick={() => copy("Prompt")}>
          {copied ? <Check aria-hidden="true" /> : <Clipboard aria-hidden="true" />}
          {copied ? "Copied" : "Copy prompt"}
        </button>
        <button type="button" ref={more} className={s.more} aria-label="More hand-off options" popoverTarget={menuId}>
          <Ellipsis aria-hidden="true" />
        </button>
        <HandoffPreview id={id} number={number} meta={meta} onClose={restorePreviewFocus} renderTrigger={(openPreview) => (
          <div id={menuId} className={s.options} ref={menu} popover="auto">
            <button type="button" className={s.secondary} aria-disabled={busy} onClick={() => copy("JSON")}>Copy JSON</button>
            <button type="button" ref={show} className={s.secondary} onClick={() => {
              dismissOptions();
              openPreview();
            }}>Show prompt</button>
          </div>
        )} />
        <p className={s.feedback} data-error={notice?.error} aria-live="polite">
          {copied ? "Prompt copied. Paste it into your coding agent." : notice?.text}
        </p>
        {!handed && (
          <>
            {!notice && <p className={s.help}>Paste the prompt into your coding agent to fix each open comment and mark it verified.</p>}
            <div className={s.finish}>
              <button type="button" className={s.secondary} aria-disabled={busy} onClick={(event) => confirmHandoff(event.currentTarget)}>
                <Check aria-hidden="true" />Mark done
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
