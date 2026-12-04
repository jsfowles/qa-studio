import type { Annotation, Breakpoint, Capture, Mark } from "./model";

export const roundParam = "qa-round";
export const noteParam = "qa-note";
export const roundCodeParam = "qa-round-code";
export const roundLaunchParam = "qa-round-launch";
export const isRoundId = (value: string | null): value is string => /^[0-9a-f]{64}$/.test(value ?? "");
export const isCommentId = (value: string) => /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(value);

export type RoundNote = Pick<Annotation, "id" | "comment" | "priority" | "targets" | "video"> & {
  capture: Pick<Capture, "url" | "path" | "selector" | "rect" | "point" | "breakpoint"> & {
    viewport: Pick<Capture["viewport"], "width" | "height">;
  };
  done: boolean;
  image: boolean;
  drawing: boolean;
};

export type ViewedRound = {
  number: number;
  dashboard: string;
  breakpoints: Breakpoint[];
  notes: RoundNote[];
};

export type NoteDrawing = Mark[];
