"use client";
import { Check, Clipboard } from "lucide-react";
import { useState, type ReactNode } from "react";
import { handoffText, markHandedOff } from "@/app/dashboard/actions";
import { HandoffPreview, writeClipboard } from "./HandoffPreview";
import s from "./Handoff.module.scss";

export const Handoff = ({
  id,
  number,
  count,
  handed,
  priorities,
  meta,
}: {
  id: string;
  number: number;
  count: number;
  handed: boolean;
  priorities: ("high" | "medium" | "low")[];
  meta: ReactNode;
}) => {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const copy = async (kind: "JSON" | "Prompt") => {
    setBusy(true);
    try {
      await writeClipboard(handoffText(id, kind));
      setStatus(`${kind} copied`);
    } catch {
      setStatus("Copy failed. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const confirmHandoff = async () => {
    setBusy(true);
    setStatus("");
    try {
      await markHandedOff(id);
    } catch {
      setStatus("Could not confirm handoff. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside className={s.panel}>
      <div className={s.header}>
        <div>
          <strong>Hand off round {number}</strong>
          <p
            aria-live="polite"
            className={
              status
                ? status.endsWith("copied")
                  ? s.success
                  : s.error
                : undefined
            }
          >
            {status || `${count} ${count === 1 ? "comment" : "comments"}`}
          </p>
        </div>
        <div className={s.dots} aria-hidden="true">
          {priorities.map((priority) => (
            <i key={priority} data-priority={priority} />
          ))}
        </div>
      </div>
      <div className={s.buttons}>
        <button className={s.primary} data-copied={status === "Prompt copied"} disabled={busy} onClick={() => copy("Prompt")}>
          {status === "Prompt copied" ? <Check /> : <Clipboard />}
          Copy prompt
        </button>
        <button className={s.secondary} disabled={busy} onClick={() => copy("JSON")}>
          Copy JSON
        </button>
        <button className={s.secondary} disabled={busy || handed} onClick={confirmHandoff}>
          {handed ? "Handoff confirmed" : "Confirm handoff"}
        </button>
      </div>
      <HandoffPreview id={id} number={number} meta={meta} />
    </aside>
  );
};
