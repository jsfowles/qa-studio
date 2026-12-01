"use client";
import { Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Removal } from "@/server/dashboard";
import { removeItem } from "@/app/dashboard/actions";
import s from "./RemoveItem.module.scss";

type Props = { target: Removal; label: string; destination: string };

const contents = {
  project: "All its rounds, comments and screenshots go with it.",
  session: "All its rounds, comments and screenshots go with it.",
  round: "Its comments and screenshots go with it.",
};

export const RemoveItem = ({ target, label, destination }: Props) => {
  const router = useRouter();
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await removeItem(target);
      router.replace(destination);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  // Without the popover API the panel never opens, so ask the browser's own way instead.
  const open = () => {
    if (!Object.hasOwn(HTMLElement.prototype, "popover") && window.confirm(`Delete ${label}? ${contents[target.kind]} This can’t be undone.`))
      remove();
  };
  return (
    <>
      <button type="button" className={s.trigger} popoverTarget={id} onClick={open} aria-label={`Delete ${label}`}>
        <Trash2 aria-hidden="true" />
      </button>
      <div
        id={id}
        popover="auto"
        className={s.panel}
        role="group"
        aria-label={`Delete ${label}`}
        onToggle={(event) => event.newState === "open" && cancel.current?.focus()}
      >
        <p>
          <strong>Delete {label}?</strong> {contents[target.kind]} This can’t be undone.
        </p>
        {failed && <p role="alert">Couldn’t delete. Try again.</p>}
        <div className={s.actions}>
          <button ref={cancel} type="button" popoverTarget={id} popoverTargetAction="hide">
            Cancel
          </button>
          <button type="button" className={s.danger} onClick={remove} disabled={busy}>
            {busy ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>
    </>
  );
};
