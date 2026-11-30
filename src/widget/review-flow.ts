import type { Annotation, Capture, DrawingTool, Mark } from "./model";

export type ReviewMode = "list" | "pick" | "edit" | "draw";
/** What sits beside the rail while listing: nothing, the drafts, or the export as JSON. */
export type Tray = "drafts" | { json: string; copyFailed?: boolean } | null;

export type ReviewFlow = {
  /** Closed leaves only the launcher on the page. */
  open: boolean;
  mode: ReviewMode;
  /** The comment being written. */
  edit: Annotation | null;
  tray: Tray;
  /** While picking a replacement target, the selector of the one being replaced. */
  reselecting: string | null;
  tool: DrawingTool;
};

export type ReviewAction =
  | { type: "panel"; open: boolean }
  | { type: "tray"; tray: Tray | ((current: Tray) => Tray) }
  | { type: "pick" }
  | { type: "reselect" }
  | { type: "target"; capture: Capture; id: string; now: string }
  | { type: "sameTarget" }
  | { type: "openDraft"; draft: Annotation }
  | { type: "change"; edit: (current: Annotation) => Annotation }
  | { type: "draw"; tool: DrawingTool }
  | { type: "drawn"; mark: Mark | null }
  | { type: "cancel" }
  | { type: "leaveEditor" };

export const startFlow = (open: boolean): ReviewFlow => ({
  open,
  mode: "list",
  edit: null,
  tray: null,
  reselecting: null,
  tool: "arrow",
});

/** Cancelling a drawing, or the search for a replacement target, goes back to the comment being written. */
export const cancelReturnsToEditor = (flow: ReviewFlow) =>
  flow.mode === "draw" || (flow.mode === "pick" && flow.reselecting !== null && flow.edit !== null);

/** Every move a reviewer can make between listing drafts, picking a target, writing a comment and drawing on it. */
export const reviewFlow = (flow: ReviewFlow, action: ReviewAction): ReviewFlow => {
  switch (action.type) {
    case "panel":
      return { ...flow, open: action.open, tray: null };
    case "tray":
      return { ...flow, tray: typeof action.tray === "function" ? action.tray(flow.tray) : action.tray };
    case "pick":
      return { ...flow, open: true, mode: "pick", edit: null, tray: null, reselecting: null };
    case "reselect":
      return flow.edit ? { ...flow, mode: "pick", reselecting: flow.edit.capture.selector } : flow;
    case "target": {
      // A replacement target keeps what the reviewer wrote. Markup and image belonged to the old target.
      const previous = flow.edit;
      return {
        ...flow,
        open: true,
        mode: "edit",
        reselecting: null,
        edit: {
          id: previous?.id || action.id,
          comment: previous?.comment || "",
          priority: previous?.priority || "medium",
          repeatAsk: previous?.repeatAsk,
          capture: action.capture,
          targets: previous?.targets ?? { breakpoints: [action.capture.breakpoint.id] },
          video: previous?.video,
          marks: [],
          screenshot: null,
          createdAt: previous?.createdAt || action.now,
        },
      };
    }
    case "sameTarget":
      return { ...flow, mode: "edit", reselecting: null };
    case "openDraft":
      return { ...flow, open: true, mode: "edit", edit: structuredClone(action.draft), reselecting: null };
    case "change":
      return flow.edit ? { ...flow, edit: action.edit(flow.edit) } : flow;
    case "draw":
      return flow.edit ? { ...flow, mode: "draw", tool: action.tool } : flow;
    case "drawn":
      return {
        ...flow,
        mode: "edit",
        edit: flow.edit && action.mark ? { ...flow.edit, marks: [...flow.edit.marks, action.mark] } : flow.edit,
      };
    case "cancel":
      if (flow.mode !== "pick" && flow.mode !== "draw") return flow;
      return { ...flow, mode: cancelReturnsToEditor(flow) ? "edit" : "list", reselecting: null };
    case "leaveEditor":
      return { ...flow, mode: "list", edit: null, reselecting: null };
  }
};
