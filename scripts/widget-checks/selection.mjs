import { expect } from "@playwright/test";
import { join } from "node:path";
import { idleFrames } from "./widget.mjs";

export const checkSelection = async (page, widget, { out, engine }) => {
  const { panel, rail, drafts, more, moreButton, draftsButton, commentButton, copy } = widget;
  const gapButton = rail.getByRole("button", { name: "Measure gap", exact: true });
  await expect(rail).toBeVisible();
  expect(await idleFrames(page)).toBe(0);
  await expect(gapButton).toHaveCount(0);
  await expect(commentButton).toHaveAttribute("aria-keyshortcuts", "C");
  const shortcutHint = commentButton.locator("kbd");
  await expect(shortcutHint).toBeVisible();
  await expect(shortcutHint).toHaveText("C");
  await commentButton.focus();
  await page.keyboard.press("ArrowRight");
  await expect(moreButton).toBeFocused();
  await expect(draftsButton).toHaveCount(0);
  await expect(drafts).toBeHidden();
  await expect(copy).toHaveCount(0);
  await moreButton.focus();
  await page.keyboard.press("Enter");
  await expect(more.getByRole("button", { name: "Hide pins", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(moreButton).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Period");
  await expect(page.getByRole("button", { name: "Open QA Studio" })).toBeFocused();
  await page.keyboard.press("c");
  await expect(page.getByRole("button", { name: "Open QA Studio" })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Period");
  await expect(moreButton).toBeFocused();
  await expect(
    panel.getByRole("button", { name: "Spacing", exact: true })
  ).toHaveCount(0);
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "shortcut-input";
    const editor = document.createElement("div");
    editor.id = "shortcut-editor";
    editor.contentEditable = "true";
    document.body.prepend(input, editor);
  });
  const hostInput = page.locator("#shortcut-input");
  const hostEditor = page.locator("#shortcut-editor");
  await hostInput.press("c");
  await expect(hostInput).toHaveValue("c");
  await hostEditor.press("c");
  await expect(hostEditor).toHaveText("c");
  await page.evaluate(() => {
    document.getElementById("shortcut-input").remove();
    document.getElementById("shortcut-editor").remove();
  });
  await page.keyboard.press("Control+c");
  await expect(panel.getByRole("button", { name: "Comment", exact: true })).toBeVisible();
  const pickHint = page.getByText("Click an element to comment", { exact: true });
  const firstBlock = page.locator("#first");
  await firstBlock.evaluate((node) => { node.style.cursor = "help"; });
  await expect(pickHint).toBeHidden();
  await commentButton.click();
  await expect(pickHint).toBeVisible();
  await expect(firstBlock).toHaveCSS("cursor", "crosshair");
  const hintBounds = await pickHint.boundingBox();
  const toolbarBounds = await rail.boundingBox();
  expect(hintBounds.y + hintBounds.height).toBeLessThan(toolbarBounds.y);
  await firstBlock.hover({ position: { x: 100, y: 90 } });
  await expect(page.locator("[data-qa-outline]")).toBeVisible();
  await expect(page.getByText("article", { exact: true })).toBeVisible();
  await firstBlock.locator("h1").hover();
  const headingTag = page.getByText("h1 · First block", { exact: true });
  await expect(headingTag).toBeVisible();
  expect(await pickHint.boundingBox()).toEqual(hintBounds);
  await page.screenshot({ path: join(out, `pick-${engine}.png`) });
  await page.keyboard.press("Escape");
  await expect(pickHint).toBeHidden();
  await expect(headingTag).toBeHidden();
  await expect(firstBlock).toHaveCSS("cursor", "help");
  await page.keyboard.press("c");
  const cancelPick = panel.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancelPick).toBeFocused();
  await expect(cancelPick).toHaveAccessibleDescription(/Tab to one and press Enter/);
  await expect(pickHint).toBeVisible();
  await firstBlock.click({ position: { x: 100, y: 90 } });
  await expect(pickHint).toBeHidden();
  await expect(firstBlock).toHaveCSS("cursor", "help");
  await expect(panel.getByRole("heading", { name: "Add comment", exact: true })).toBeVisible();
};

export const checkInlineSelection = async (page, { commentButton }) => {
  await page.setViewportSize({ width: 1284, height: 1000 });
  for (const width of [1284, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const selector of ["#layout-text", "#partial-text", "#linked-text"]) {
      await commentButton.click();
      const target = page.locator(selector);
      await target.hover();
      const frame = await target.boundingBox();
      expect((await page.locator("[data-qa-outline]").boundingBox()).height).toBeCloseTo(frame.height, 1);
      await page.keyboard.press("Escape");
      await expect(commentButton).toBeFocused();
    }
  }
  await page.setViewportSize({ width: 1284, height: 1000 });
};
