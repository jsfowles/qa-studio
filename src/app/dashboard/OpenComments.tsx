import type { Priority } from "../../server/dashboard";
import { splitComment } from "./format";
import s from "./OpenComments.module.scss";

const levels: Priority[] = ["high", "medium", "low"];
const limit = 24;

// One dot per comment in rounds that haven't been handed off, high priority first.
export const OpenComments = ({ items }: { items: { priority: Priority; comment: string }[] }) => {
  if (!items.length) return null;

  const sorted = levels.flatMap((level) => items.filter((item) => item.priority === level));
  const shown = sorted.length > limit ? sorted.slice(0, limit - 1) : sorted;
  const counts = levels
    .map((level) => [sorted.filter((item) => item.priority === level).length, level] as const)
    .filter(([n]) => n);
  const legend = counts.map(([n, level]) => `${n} ${level}`).join(" · ");
  return (
    <div className={s.open}>
      <span className={s.label}>Awaiting handoff</span>
      <span
        className={s.dots}
        role="img"
        aria-label={`${sorted.length} awaiting handoff: ${legend}`}
      >
        {shown.map((item, i) => (
          <i
            key={i}
            data-priority={item.priority}
            title={`${item.priority[0].toUpperCase() + item.priority.slice(1)} · ${splitComment(item.comment).title}`}
          />
        ))}
        {sorted.length > shown.length && <span>+{sorted.length - shown.length}</span>}
      </span>
      <span>{legend}</span>
    </div>
  );
};
