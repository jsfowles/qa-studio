import type { Mark, Point } from "@/widget/model";

const colors = { red: "#cf3b48", amber: "#b77710", blue: "#4763dc" };

// Saved points use document CSS pixels. The overlay subtracts its scroll offset.
export const MarkShape = ({
  mark,
  offset = { x: 0, y: 0 },
}: {
  mark: Mark;
  offset?: Point;
}) => {
  const points = mark.points.map((point) => ({
    x: point.x - offset.x,
    y: point.y - offset.y,
  }));
  const first = points[0],
    last = points[points.length - 1];
  if (!first || !last) return null;
  const color = colors[mark.color];
  const width = Math.abs(last.x - first.x);
  const height = Math.abs(last.y - first.y);
  const angle = Math.atan2(last.y - first.y, last.x - first.x),
    size = 12;
  const head = `${last.x - size * Math.cos(angle - 0.5)},${
    last.y - size * Math.sin(angle - 0.5)
  } ${last.x},${last.y} ${last.x - size * Math.cos(angle + 0.5)},${
    last.y - size * Math.sin(angle + 0.5)
  }`;
  return (
    <g
      data-mark={mark.id}
      fill="none"
      stroke={color}
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {mark.kind === "rectangle" ? (
        <rect
          x={Math.min(first.x, last.x)}
          y={Math.min(first.y, last.y)}
          width={width}
          height={height}
        />
      ) : (
        <polyline
          points={points.map((point) => `${point.x},${point.y}`).join(" ")}
        />
      )}
      {mark.kind === "arrow" && <polyline points={head} />}
    </g>
  );
};
