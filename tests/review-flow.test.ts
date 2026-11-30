import { expect, it } from "vitest";
import type { Mark } from "../src/widget/model";
import { cancelReturnsToEditor, reviewFlow, startFlow, type ReviewAction, type ReviewFlow } from "../src/widget/review-flow";
import { widgetExport } from "./support/export";

const [draft] = widgetExport({ comments: ["Tighten this heading."] }).batch.annotations;
const otherCapture = { ...draft.capture, selector: "#footer", element: "footer#footer" };
const target = (capture = draft.capture): ReviewAction => ({ type: "target", capture, id: "new-id", now: "2026-11-30T00:00:00.000Z" });
const arrow: Mark = { id: crypto.randomUUID(), kind: "arrow", color: "amber", points: [{ x: 0, y: 0 }, { x: 40, y: 40 }] };
const after = (...actions: ReviewAction[]) => actions.reduce(reviewFlow, startFlow(true));

it("starts on the list with nothing open beside the rail", () => {
  expect(startFlow(false)).toEqual({ open: false, mode: "list", edit: null, tray: null, reselecting: null, tool: "arrow" });
});

it("opens a new comment on the element a reviewer picks", () => {
  const picking = reviewFlow({ ...startFlow(false), tray: "drafts" }, { type: "pick" });
  expect(picking).toMatchObject({ open: true, mode: "pick", edit: null, tray: null });

  const writing = reviewFlow(picking, target());
  expect(writing.mode).toBe("edit");
  expect(writing.edit).toMatchObject({
    id: "new-id",
    comment: "",
    priority: "medium",
    capture: draft.capture,
    targets: { breakpoints: [draft.capture.breakpoint.id] },
    marks: [],
    screenshot: null,
    createdAt: "2026-11-30T00:00:00.000Z",
  });
});

it("goes back to the list when picking is cancelled before a target is chosen", () => {
  expect(after({ type: "pick" }, { type: "cancel" })).toMatchObject({ mode: "list", edit: null });
});

it("keeps the words but not the markup when the target is replaced", () => {
  const written = after({ type: "openDraft", draft: { ...draft, marks: [arrow], screenshot: "data:image/png;base64,AAAA" } });
  const picking = reviewFlow(written, { type: "reselect" });
  expect(picking).toMatchObject({ mode: "pick", reselecting: draft.capture.selector });

  const moved = reviewFlow(picking, target(otherCapture));
  expect(moved).toMatchObject({ mode: "edit", reselecting: null });
  expect(moved.edit).toMatchObject({ id: draft.id, comment: draft.comment, createdAt: draft.createdAt, capture: otherCapture, marks: [], screenshot: null });
});

it("returns to the comment unchanged when the same target is picked or the search is cancelled", () => {
  const picking = after({ type: "openDraft", draft }, { type: "reselect" });
  expect(cancelReturnsToEditor(picking)).toBe(true);
  for (const action of [{ type: "sameTarget" }, { type: "cancel" }] as const) {
    expect(reviewFlow(picking, action)).toMatchObject({ mode: "edit", reselecting: null, edit: draft });
  }
});

it("adds markup to the comment when a drawing finishes, and nothing when it is cancelled", () => {
  const drawing = after({ type: "openDraft", draft }, { type: "draw", tool: "rectangle" });
  expect(drawing).toMatchObject({ mode: "draw", tool: "rectangle" });
  expect(cancelReturnsToEditor(drawing)).toBe(true);

  expect(reviewFlow(drawing, { type: "drawn", mark: arrow }).edit?.marks).toEqual([arrow]);
  expect(reviewFlow(drawing, { type: "drawn", mark: null })).toMatchObject({ mode: "edit", edit: { marks: [] } });
  expect(reviewFlow(drawing, { type: "cancel" })).toMatchObject({ mode: "edit", edit: { marks: [] } });
});

it("ignores drawing and reselecting when no comment is open", () => {
  const listing = startFlow(true);
  expect(reviewFlow(listing, { type: "draw", tool: "line" })).toBe(listing);
  expect(reviewFlow(listing, { type: "reselect" })).toBe(listing);
  expect(reviewFlow(listing, { type: "cancel" })).toBe(listing);
  expect(reviewFlow(listing, { type: "change", edit: (current) => ({ ...current, comment: "x" }) })).toBe(listing);
});

it("edits a copy of a saved draft, so leaving the editor changes nothing", () => {
  const editing = after({ type: "openDraft", draft }, { type: "change", edit: (current) => ({ ...current, comment: "Reworded." }) });
  expect(editing.edit?.comment).toBe("Reworded.");
  expect(draft.comment).toBe("Tighten this heading.");
  expect(reviewFlow(editing, { type: "leaveEditor" })).toMatchObject({ mode: "list", edit: null });
});

it("closes whatever is beside the rail when the panel opens or closes", () => {
  const showing: ReviewFlow = { ...startFlow(true), tray: { json: "{}" } };
  expect(reviewFlow(showing, { type: "panel", open: false })).toMatchObject({ open: false, tray: null });
  expect(reviewFlow(showing, { type: "tray", tray: "drafts" }).tray).toBe("drafts");
  expect(reviewFlow(showing, { type: "tray", tray: (current) => (current === "drafts" ? null : current) }).tray).toEqual({ json: "{}" });
});
