import {
  priorityNames,
  scopeLabel,
  targetLabel,
  type Annotation,
  type Mark,
  type Point,
} from "./model";

/** A comment as the prompt needs it. The image may be inline data or only a note that one exists. */
type PromptComment = Omit<Annotation, "screenshot"> & { screenshot: unknown };

const px = (value: number) => `${Math.round(value * 100) / 100}px`;

type Frame = Annotation["capture"]["viewport"];

const frameText = ({ width, height, scrollX, scrollY }: Frame) =>
  `${width} × ${height} CSS px, scroll x=${px(scrollX)}, y=${px(scrollY)}`;

const pointText = ({ x, y }: Point) => `(${px(x)}, ${px(y)})`;

const promptMarkup = (mark: Mark, viewport: Frame) => {
  const anchors = mark.anchors?.map(({ selector }) => selector).join(" → ");
  // Rounds stored before the freehand tool was retired still carry its marks.
  const geometry = (mark.kind as string) === "draw"
    ? "See the annotations in this JSON for the full drawing path."
    : `Document endpoints: ${pointText(mark.points[0])} → ${pointText(mark.points[mark.points.length - 1])}.`;
  return `Markup: ${mark.kind} at ${frameText(mark.frame ?? viewport)}. ${geometry}${anchors ? ` Anchors: ${anchors}` : ""}`;
};

const promptComment = (item: PromptComment, index: number) => {
  const { capture, comment, priority } = item;
  return [
    `### Comment ${index}`,
    `> ${comment.replaceAll("\n", "\n> ")}`,
    "",
    `Page: ${capture.url}`,
    `Priority: ${priorityNames[priority]} · Scope: ${item.targets ? targetLabel(item as Annotation) : scopeLabel(capture.breakpoint)}`,
    ...(capture.element ? [`Element: ${capture.element.replace(/\s+/g, " ").trim()}`] : []),
    `Selector: ${capture.selector}`,
    ...(capture.classes ? [`Classes: ${capture.classes}`] : []),
    `Captured on ${capture.breakpoint.label} at ${frameText(capture.viewport)}`,
    ...(item.video ? [`Recording: ${item.video}`] : []),
    ...(item.screenshot ? ["Saved image: See the matching annotation in this JSON."] : []),
    ...item.marks.map((mark) => promptMarkup(mark, capture.viewport)),
  ].join("\n");
};

/** The readable summary of a round that travels with its JSON when it is handed off. */
export const roundPrompt = (annotations: PromptComment[]) =>
  [
    "# QA feedback",
    "",
    "Use each comment’s page, viewport, and captured evidence to locate the affected area. Flag comments with unclear targets.",
    "",
    "## Comments",
    "",
    annotations.map((item, index) => promptComment(item, index + 1)).join("\n\n"),
  ].join("\n");
