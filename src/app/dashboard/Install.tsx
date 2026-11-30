"use client";
import { Layers } from "lucide-react";
import { useState } from "react";
import s from "./Install.module.scss";
export const Install = ({ project }: { project: string }) => {
  const [status, setStatus] = useState("");
  const tag = `<script defer src="https://qa-studio-fawn.vercel.app/qa-studio.js" data-project="${project}"></script>`;
  return (
    <section className={s.install}>
      <span className={s.icon}>
        <Layers size={20} />
      </span>
      <div>
        <h2>No QA rounds yet</h2>
        <p>A round shows up here when a reviewer submits QA from a preview.</p>
      </div>
      <code>{tag}</code>
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(tag);
            setStatus("Copied");
          } catch {
            setStatus("Copy failed. Try again.");
          }
        }}
      >
        Copy script tag
      </button>
      <span role="status">{status}</span>
    </section>
  );
};
