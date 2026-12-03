import {
  targetLabel,
  type Annotation,
  type FeedbackFile,
  type Mark,
  type Point,
} from "./model";

/** A comment as the prompt needs it. The image may be inline data or only a note that one exists. */
type PromptComment = Omit<Annotation, "screenshot"> & { screenshot: unknown };

/** The parts of a round's file that the prompt is built from. */
type PromptRound = Pick<FeedbackFile, "exportedAt" | "project"> & {
  batch: Pick<FeedbackFile["batch"], "id" | "title"> & { annotations: PromptComment[] };
};

const rounded = (value: number) => Math.round(value * 100) / 100;
const px = (value: number) => `${rounded(value)}px`;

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
  return `- ${mark.kind} at ${frameText(mark.frame ?? viewport)}. ${geometry}${anchors ? ` Anchors: ${anchors}` : ""}`;
};

const imageKinds = { upload: "uploaded reference", capture: "capture of the element" };

type ImageLink = (comment: string) => string;

const promptComment = (item: PromptComment, index: number, imageLink?: ImageLink) => {
  const { capture, marks } = item;
  const { rect, viewport } = capture;
  const where = imageLink ? `at ${imageLink(item.id)}` : `in the round data at .batch.annotations[${index}].screenshot`;
  const image = item.screenshot
    ? `${item.imageType ? imageKinds[item.imageType] : "kind not recorded"}, ${where}`
    : "none";
  return [
    `<comment n="${index + 1}" id="${item.id.slice(0, 8)}" priority="${item.priority}">`,
    "<reviewer_text>",
    item.comment,
    "</reviewer_text>",
    `Page: ${capture.url}`,
    ...(capture.element ? [`Clicked element: ${capture.element.replace(/\s+/g, " ").trim()}`] : []),
    `Classes: ${capture.classes || "none"}`,
    `Selector: ${capture.selector}`,
    `Element box: ${rounded(rect.width)} × ${rounded(rect.height)} at document (${rounded(rect.x)}, ${rounded(rect.y)})`,
    `Viewport: ${viewport.width} × ${viewport.height}, scrolled to y=${rounded(viewport.scrollY)} (widget label: ${capture.breakpoint.label})`,
    `Applies to: ${targetLabel(item as Annotation)}`,
    `Marks:${marks.length ? "" : " none"}`,
    ...marks.map((mark) => promptMarkup(mark, viewport)),
    `Image: ${image}`,
    `Recording: ${item.video ?? "none"}`,
    "</comment>",
  ].join("\n");
};

/**
 * The instructions for a coding agent when a round is handed off.
 * The widget's prompt travels inside the round's JSON, so it points at that JSON for images.
 * The dashboard's prompt is pasted by itself: it adds the project's brief, a link to each image and
 * the stored round's id for checking fixes off, and leaves out the lines about a data file. Briefs stay out of the widget's public script.
 */
export const roundPrompt = (
  { exportedAt, project, batch }: PromptRound,
  { brief, imageLink, only, round }: { brief?: string; imageLink?: ImageLink; only?: string; round?: string } = {},
) => {
  // One comment can be handed off alone. It keeps its number in the round, so the report still matches.
  const shown = batch.annotations.flatMap((item, index) => (!only || item.id === only ? [{ item, index }] : []));
  const count = shown.length;
  const imageNote = !imageLink
    ? "\n- The round data file is JSON and holds images as base64. Query it with \`jq\`. Do not read it whole. To look at an image, decode it to a temporary file outside the repository and open that file."
    : shown.some(({ item }) => item.screenshot)
      ? "\n- An image line gives a link that works for a day. Download the image to a temporary file outside the repository and open that file."
      : "";
  const source = Object.entries({ Branch: project.branch, PR: project.pr, Commit: project.commit, Deploy: project.deploy })
    .flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []))
    .join(" · ");
  return `# QA round for ${project.name}

A reviewer looked at a deployed preview of this project and left ${count} ${count === 1 ? "comment" : "comments"}. Fix the ones you can in this repository.

<round>
Project: ${project.name} (${project.id})
Round: ${batch.title} · id ${batch.id} · sent ${exportedAt}
Reviewed at: ${project.previewUrl}${source ? `\n${source}` : ""}
</round>

<project_brief>
${brief ?? "No project brief is included with this round."}
</project_brief>

- Each comment below has the reviewer's words and what they clicked. Use the click to locate the issue. For repeated elements such as labels or validation messages, use the reviewer’s words and the design to identify which instances and widths share the change. State that scope before editing and check every affected instance.
- Go by the viewport width, not the Mobile, Tablet or Desktop label.${imageNote}
- For visual feedback that refers to Figma, inspect the exact layer or variant for each affected state before editing. Use Figma Inspect or the API to record the layer link, fill color and opacity, layer opacity, stroke color, opacity, width and alignment, and any relevant effects. Treat generated CSS as a hint.
- Exercise each affected state in the browser at the reviewed viewport. Compare the computed styles and rendered appearance with the Figma reference. Report the expected and observed values. If you cannot inspect a layer or verify a state, leave that Figma match open and say what is missing.
- For a reported flash, reproduce the full interaction with normal motion. Capture the transition from pointer down through focus and the first painted frames. A settled screenshot only verifies the end state.
- When focus moves between fields, watch the field losing focus and the field gaining focus together. Check both in the first painted frames and after they settle. Repeat until every affected field has been checked entering and leaving focus.
- For #repeat, compare the current report with the previous fix and its check. Record what that check missed and what you observed when replaying the report on the reviewed build.
- A nudge or move of N px means the element's rendered position changes by N. Check that the property you change gives the full movement.
- If the comment and design leave the affected elements or widths unclear and the choice changes the fix, state the two scopes and ask the reviewer.
- If a comment needs a file or a decision that is not in the repository, leave it and say what you need.
- Do not change copy, shared tokens, or elements outside the confirmed scope. No cleanups.
- Run ${brief ? "the checks in the brief" : "the repository's checks"} once at the end. Do not commit or push.
- Finish with one line per comment: its number, what you changed and where (file path from the repository root, old value to new value), or why you left it.${round ? `\n- If you are later asked to check these fixes on a preview and the QA Studio tools are connected, call \`get_round\` and \`check_off_comments\` with round id ${round}.` : ""}

<comments>
${shown.map(({ item, index }) => promptComment(item, index, imageLink)).join("\n\n")}
</comments>`;
};
