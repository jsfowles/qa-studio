"use client";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Removal } from "@/server/dashboard";
import { removeItem } from "@/app/dashboard/actions";
import s from "./RemoveItem.module.scss";

type Props = { target: Removal; label: string; destination: string };

export const RemoveItem = ({ target, label, destination }: Props) => {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const contents = {
    project: "all its QA reviews, rounds, comments, and screenshots",
    session: "all its QA rounds, comments, and screenshots",
    round: "its comments and screenshots",
  };
  const remove = async () => {
    if (
      !window.confirm(
        `Delete ${label} from QA Studio, including ${contents[target.kind]}? This is permanent.`,
      )
    )
      return;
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
  return (
    <span className={s.control}>
      <button
        type="button"
        onClick={remove}
        disabled={busy}
        aria-label={`Delete ${label}`}
        title={`Delete ${label}`}
      >
        <Trash2 size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
      {failed && <span role="alert">Couldn’t delete. Try again.</span>}
    </span>
  );
};
