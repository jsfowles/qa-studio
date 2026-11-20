import { expect, test } from "vitest";
import { pinPosition } from "../src/widget/capture";

const rect = { x: 100, y: 50, width: 200, height: 100 };
const viewport = { width: 320, height: 240 };

test("a pin follows the same spot when its target resizes", () => {
  const capture = { rect, point: { x: 150, y: 125 } };
  const box = { left: 20, top: 40, width: 80, height: 160 };
  expect(pinPosition(capture, box, viewport)).toEqual({ left: 26, top: 146 });
});

test("a pin stays inside the viewport until its anchor leaves it", () => {
  const capture = { rect, point: { x: 100, y: 50 } };
  const box = { left: 0, top: 0, width: 100, height: 50 };
  expect(pinPosition(capture, box, viewport)).toEqual({ left: 0, top: 0 });
  expect(pinPosition(capture, { ...box, left: 320, top: 240 }, viewport)).toEqual({ left: 292, top: 212 });
  expect(pinPosition(capture, { ...box, left: 321, top: 240 }, viewport)).toBeNull();
});

test("a legacy capture with zero area keeps a pin on the target", () => {
  const capture = { rect: { x: 0, y: 0, width: 0, height: 0 }, point: { x: 2, y: -1 } };
  const box = { left: 20, top: 40, width: 80, height: 160 };
  expect(pinPosition(capture, box, viewport)).toEqual({ left: 86, top: 26 });
});
