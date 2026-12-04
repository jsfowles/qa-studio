import { expect } from "@playwright/test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { openDrafts, idleFrames } from "./widget.mjs";

export const checkDrafts = async (page, widget, { out, engine }) => {
  const { panel, rail, draftItems, more, moreButton, commentButton, copyExport } = widget;
  await openDrafts(panel);
  await expect(draftItems).toHaveCount(1);
  await expect(panel.getByRole("button", { name: /^Remove/ })).toHaveCount(
    0
  );
  await panel.getByRole("button", { name: /^Edit comment \d+$/ }).click();
  await panel
    .getByRole("button", { name: "Remove comment", exact: true })
    .click();
  await expect(draftItems).toHaveCount(0);
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(draftItems).toHaveCount(1);
  // A draft can also be deleted from its card, with the same undo.
  await openDrafts(panel);
  await panel.getByRole("button", { name: "Delete comment 1", exact: true }).click();
  await expect(draftItems).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Undo", exact: true })).toBeFocused();
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(draftItems).toHaveCount(1);
  await commentButton.click();
  await page.locator("#second").click({ position: { x: 100, y: 90 } });
  await panel.locator("#qa-comment").fill("Adjust the second card.");
  await panel.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect(draftItems).toHaveCount(2);

  // Reproduce drafts saved before the capture and drawing changes.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("qa-studio:file:"));
    const saved = JSON.parse(localStorage.getItem(key));
    const [first, second] = saved.drafts.map(({ capture }) => capture);
    saved.drafts[0].screenshotNote = "Uploaded reference image.";
    saved.drafts[0].imageFrame = { rect: first.rect, viewport: first.viewport };
    Object.assign(second, {
      styles: { display: "block" },
      parent: { element: "main", selector: "main", styles: { display: "grid" } },
      pseudos: [{ name: "::before", styles: { display: "inline" } }],
    });
    const x = first.rect.x + first.rect.width / 2;
    const measurement = {
      id: crypto.randomUUID(),
      kind: "measure",
      color: "amber",
      label: "40px vertical gap",
      points: [{ x, y: first.rect.y + first.rect.height }, { x, y: second.rect.y }],
      anchors: [first, second].map(({ selector, rect }) => ({ selector, rect })),
      frame: second.viewport,
    };
    saved.drafts[0].videoFile = {
      id: crypto.randomUUID(),
      name: "old-recording.mp4",
      size: 1024,
      type: "video/mp4",
    };
    saved.drafts[0].marks.push(measurement);
    const rectangle = saved.drafts[0].marks.find((mark) => mark.kind === "rectangle");
    for (const kind of ["square", "circle", "draw"]) {
      saved.drafts[0].marks.push({ ...rectangle, id: crypto.randomUUID(), kind });
    }
    saved.drafts[1].marks.push({ ...measurement, id: crypto.randomUUID() });
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByRole("button", { name: /^Comment \d+,/ })).toHaveCount(2);
  await page.getByRole("button", { name: /Comment 2, .*Adjust the second card/ }).click();
  await expect(panel.locator("#qa-comment")).toBeFocused();
  await expect(panel.locator("#qa-comment")).toHaveValue("Adjust the second card.");
  await expect(page.locator("[data-qa-overlay] [data-mark]")).toHaveCount(0);
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  const file = await copyExport();
  await expect(draftItems).toHaveCount(2);
  const item = file.batch.annotations.find((a) => a.video);
  expect(item.targets).toEqual({
    breakpoints: ["tablet", "desktop", "mobile"],
    min: 360,
    max: 1800,
  });
  expect(item.capture.viewport.width).toBe(1284);
  expect(item.video).toBe("https://example.com/recording");
  expect(item).not.toHaveProperty("videoFile");
  const { comments } = JSON.parse(file.prompt.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  const evidence = comments.find((comment) => comment.id === item.id).previewEvidence;
  expect(evidence.recording).toBe(item.video);
  expect(file.prompt).not.toContain("old-recording.mp4");
  expect(item).not.toHaveProperty("screenshotNote");
  expect(item.imageFrame).toEqual({ rect: item.capture.rect });
  expect(item.imageType).toBe("upload");
  expect(item.marks.map((m) => m.kind)).toEqual(["arrow", "line", "rectangle"]);
  const [start, end] = item.marks.find((mark) => mark.kind === "rectangle").points;
  expect([Math.abs(end.x - start.x), Math.abs(end.y - start.y)]).toEqual([60, 45]);
  expect(evidence.marks.map((mark) => mark.kind)).toEqual(["arrow", "line", "rectangle"]);
  expect(item.marks.every((m) => m.anchors?.length)).toBe(true);
  const restored = file.batch.annotations.find(
    (a) => a.comment === "Adjust the second card."
  );
  expect(restored.capture.selector).toBe("#second");
  expect(restored.capture.viewport.width).toBe(1284);
  for (const capture of [item.capture, restored.capture]) {
    for (const key of ["styles", "parent", "pseudos"]) {
      expect(capture).not.toHaveProperty(key);
    }
  }
  expect(restored.marks).toEqual([]);
  await panel
    .getByRole("button", { name: /^Edit comment \d+$/ })
    .first()
    .click();
  const restoredBoxes = page.locator("[data-qa-overlay] [data-mark] rect");
  await expect(restoredBoxes).toHaveCount(1);
  await expect(restoredBoxes.nth(0)).toHaveAttribute("width", "60");
  await expect(page.locator("[data-qa-overlay] [data-mark] ellipse")).toHaveCount(0);
  await expect(page.locator("[data-qa-overlay] [data-mark] polyline")).toHaveCount(3);
  await page.evaluate(() => {
    window.qaSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("qa-studio:file:"))
        throw new DOMException("Full", "QuotaExceededError");
      return window.qaSet.call(this, key, value);
    };
  });
  await panel
    .getByRole("button", { name: "Remove comment", exact: true })
    .click();
  await expect(panel.getByRole("alert")).toContainText(
    "Browser storage is full"
  );
  await page.evaluate(() => {
    Storage.prototype.setItem = window.qaSet;
  });
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(draftItems).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^Comment \d+,/ })).toHaveCount(2);
  await moreButton.click();
  await more.getByRole("button", { name: "Hide pins", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Comment \d+,/ })).toHaveCount(0);
  await expect(draftItems).toHaveCount(2);
  expect(await idleFrames(page)).toBe(0);
  await page.reload();
  await expect(rail).toBeVisible();
  await expect(page.getByRole("button", { name: /^Comment \d+,/ })).toHaveCount(0);
  await moreButton.click();
  await more.getByRole("button", { name: "Show pins", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "Import JSON", exact: true })
  ).toHaveCount(0);
  await expect(panel.locator("#qa-import, #qa-import-file")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  // Keep the first target in view if the browser restored a scroll position on reload.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByRole("button", { name: /^Comment \d+,/ })).toHaveCount(1);
  await page.setViewportSize({ width: 340, height: 844 });
  await expect(page.getByRole("button", { name: /^Comment \d+,/ })).toHaveCount(0);
  expect(await idleFrames(page)).toBe(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: /^Comment \d+,/ })).toHaveCount(1);
  await writeFile(
    join(out, `export-${engine}.json`),
    JSON.stringify(file, null, 2)
  );
};
