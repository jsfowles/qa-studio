import type { Mark, Point } from "./model";

const colors = { red: "#cf3b48", amber: "#b77710", blue: "#4763dc" };

// Saved points use document CSS pixels. The live overlay subtracts its scroll offset;
// the inbox keeps document coordinates inside the captured viewport's SVG viewBox.
export function MarkShape({
  mark,
  offset = { x: 0, y: 0 },
}: {
  mark: Mark;
  offset?: Point;
}) {
  const points = mark.points.map((point) => ({
    x: point.x - offset.x,
    y: point.y - offset.y,
  }));
  const first = points[0],
    last = points[points.length - 1];
  if (!first || !last) return null;
  const color = colors[mark.color];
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
      {mark.kind === "circle" ? (
        <ellipse
          cx={(first.x + last.x) / 2}
          cy={(first.y + last.y) / 2}
          rx={Math.abs(last.x - first.x) / 2}
          ry={Math.abs(last.y - first.y) / 2}
        />
      ) : (
        <polyline
          points={points.map((point) => `${point.x},${point.y}`).join(" ")}
        />
      )}
      {mark.kind === "arrow" && <polyline points={head} />}
      {mark.kind === "measure" && (
        <>
          <circle cx={first.x} cy={first.y} r="4" fill="white" />
          <circle cx={last.x} cy={last.y} r="4" fill="white" />
          <text
            x={(first.x + last.x) / 2}
            y={(first.y + last.y) / 2 - 12}
            fill={color}
            stroke="white"
            strokeWidth="4"
            paintOrder="stroke"
            textAnchor="middle"
            style={{
              font: '600 12px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
            }}
          >
            {mark.label}
          </text>
        </>
      )}
    </g>
  );
}
