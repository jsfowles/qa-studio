"use client";
import { Check } from "lucide-react";
import { useState } from "react";
import type { CheckOff as Evidence } from "@/server/check-offs";
import { reopen } from "@/app/dashboard/actions";
import { SentTime } from "./SentTime";
import s from "./CheckOff.module.scss";

type Props = { project: string; round: string; comment: string; at: string; evidence: Evidence };

/** What an agent saw when it checked a comment off, and the way for a reviewer to disagree. */
export const CheckOff = ({ project, round, comment, at, evidence }: Props) => {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const page = new URL(evidence.url);
  const repo = `https://github.com/${project}`;
  const { source, commit } = evidence;
  const send = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await reopen(round, comment);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <div className={s.check}>
      <p className={s.head}>
        <span className={s.done}>
          <Check aria-hidden="true" />
          Done
        </span>
        <span>
          Checked off by an agent · <SentTime at={at} />
        </span>
        <button type="button" className={s.reopen} onClick={send} disabled={busy}>
          {busy ? "Reopening…" : "Reopen"}
        </button>
      </p>
      <p className={s.result}>{evidence.result}</p>
      <p className={s.facts}>
        <a href={evidence.url}>{page.host + page.pathname}</a>
        <span>
          {evidence.viewport.width} × {evidence.viewport.height}
        </span>
        {evidence.interaction && <span>{evidence.interaction}</span>}
        {source && (
          <a href={`${repo}/blob/${source.commit}/${source.path.split("/").map(encodeURIComponent).join("/")}#L${source.line}`}>
            {source.path}:{source.line} · {source.commit.slice(0, 7)}
          </a>
        )}
        {commit && commit !== source?.commit && (
          <a href={`${repo}/commit/${commit}`}>Preview commit {commit.slice(0, 7)}</a>
        )}
      </p>
      {failed && <p role="alert">Couldn’t reopen. Try again.</p>}
    </div>
  );
};
