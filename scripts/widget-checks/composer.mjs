import { expect } from "@playwright/test";
import { png } from "./widget.mjs";

const points = (value) => value.split(" ").map((p) => p.split(",").map(Number));

export const checkComposer = async (page, { panel, drafts }) => {
  const editingRail = panel.locator('[role="toolbar"]');
  await expect(editingRail).toBeVisible();
  await expect(editingRail).toHaveAttribute("inert", "");
  const editorBox = await panel.locator("#qa-comment-panel").boundingBox();
  const railBox = await editingRail.boundingBox();
  expect(railBox.y - (editorBox.y + editorBox.height)).toBeGreaterThan(0);
  await expect(panel.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Reselect", exact: true })).toBeVisible();
  await panel
    .locator("#qa-comment")
    .fill("Align this block across the selected sizes.");
  const desktop = panel.getByRole("button", { name: "Desktop", exact: true });
  const mobileChoice = panel.getByRole("button", { name: "Mobile", exact: true });
  const tablet = panel.getByRole("button", { name: "Tablet", exact: true });
  const from = panel.getByRole("spinbutton", { name: "From width" });
  const to = panel.getByRole("spinbutton", { name: "To width" });
  await expect(desktop).toHaveAttribute("aria-pressed", "true");
  await expect(desktop).toBeDisabled();
  await expect(mobileChoice).toHaveText("");
  await expect(from).toHaveValue("");
  await expect(to).toHaveValue("");
  const [appliesTo, widthRange] = await panel.locator("#qa-scope fieldset").evaluateAll(
    (fields) => fields.map((field) => field.getBoundingClientRect().toJSON())
  );
  expect(Math.abs(widthRange.top - appliesTo.top)).toBeLessThan(0.5);
  expect(widthRange.left).toBeGreaterThanOrEqual(appliesTo.right + 12);
  await mobileChoice.press("Space");
  await tablet.click();
  await expect(mobileChoice).toHaveAttribute("aria-pressed", "true");
  await expect(tablet).toHaveAttribute("aria-pressed", "true");
  await desktop.click();
  await expect(desktop).toHaveAttribute("aria-pressed", "false");
  await mobileChoice.click();
  await expect(tablet).toBeDisabled();
  await desktop.click();
  await mobileChoice.click();
  await expect(tablet).toHaveAttribute("aria-pressed", "true");
  await from.fill("360");
  await to.fill("1800");
  await panel.getByRole("button", { name: "High", exact: true }).click();
  const box = await page.locator("#first").boundingBox();
  await panel.getByRole("button", { name: "Arrow", exact: true }).click();
  await page.mouse.move(box.x + 20, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 60);
  await page.mouse.up();
  const arrow = page.locator("[data-qa-overlay] [data-mark] polyline").first();
  const first = points(await arrow.getAttribute("points"));
  await page.setViewportSize({ width: 1700, height: 1000 });
  await expect
    .poll(async () => {
      const at = await page.locator("#first").boundingBox();
      const line = points(await arrow.getAttribute("points"));
      return Math.abs(line[1][0] - (at.x + at.width * (200 / box.width)));
    })
    .toBeLessThan(1);
  expect(points(await arrow.getAttribute("points"))[1][0]).not.toBe(
    first[1][0]
  );
  await page.setViewportSize({ width: 700, height: 1000 });
  await expect
    .poll(async () => {
      const at = await page.locator("#first").boundingBox(),
        line = points(await arrow.getAttribute("points"));
      return Math.abs(line[1][0] - (at.x + at.width * (200 / box.width)));
    })
    .toBeLessThan(1);
  await page.setViewportSize({ width: 1284, height: 1000 });
  const current = await page.locator("#first").boundingBox();
  await panel.getByRole("button", { name: "Line", exact: true }).click();
  await page.keyboard.down("Shift");
  await page.mouse.move(current.x + 40, current.y + 70);
  await page.mouse.down();
  await page.mouse.move(current.x + 120, current.y + 90);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const line = points(
    await page
      .locator("[data-qa-overlay] [data-mark]")
      .nth(1)
      .locator("polyline")
      .getAttribute("points")
  );
  expect(Math.abs(line[0][1] - line[1][1])).toBeLessThan(0.1);
  for (const name of ["Draw", "Circle"]) {
    await expect(panel.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  await panel.getByRole("button", { name: "Rectangle", exact: true }).click();
  await page.mouse.move(current.x + 360, current.y + 75);
  await page.mouse.down();
  await page.mouse.move(current.x + 300, current.y + 30);
  const rectangle = page.locator("[data-qa-overlay] [data-mark] rect");
  await expect(rectangle).toHaveAttribute("width", "60");
  await expect(rectangle).toHaveAttribute("height", "45");
  await page.keyboard.down("Shift");
  await expect(rectangle).toHaveAttribute("height", "60");
  await page.keyboard.up("Shift");
  await expect(rectangle).toHaveAttribute("height", "45");
  await page.mouse.up();
  await expect(rectangle).toHaveAttribute("width", "60");
  await expect(rectangle).toHaveAttribute("height", "45");
  await expect(
    panel.getByRole("button", { name: "Measure", exact: true })
  ).toHaveCount(0);
  const attach = panel.getByRole("button", { name: "Attach", exact: true });
  const attachments = panel.getByRole("group", { name: "Attachments", exact: true });
  const composerFields = panel.locator("#qa-scope");
  await expect(attachments).toBeHidden();
  await expect.poll(() => panel.locator("#qa-comment-panel").evaluate(
    (node) => node.getAnimations().length
  )).toBe(0);
  const scopeBeforeAttach = await composerFields.boundingBox();
  await expect(composerFields).toHaveCSS("opacity", "1");
  await attach.click();
  await expect(attachments).toBeVisible();
  expect(await composerFields.boundingBox()).toEqual(scopeBeforeAttach);
  await expect(composerFields).toHaveCSS("opacity", "0.36");
  await expect(composerFields).toHaveCSS("filter", "none");
  await expect(attachments).toHaveCSS("filter", "none");
  await expect(attachments.locator('input[type="file"]')).toHaveCount(1);
  await page.keyboard.down("Escape");
  await expect(attachments).toBeHidden();
  await expect(attach).toBeFocused();
  await page.keyboard.down("Escape");
  await expect(panel.getByRole("heading", { name: "Add comment" })).toBeVisible();
  await page.keyboard.up("Escape");
  await attach.click();
  await panel
    .getByRole("button", { name: "Capture element", exact: true })
    .click();
  const capture = panel.getByRole("img", { name: "Captured element and markup", exact: true });
  await expect(capture).toBeVisible({ timeout: 20000 });
  await expect(attachments).toBeHidden();
  await expect(panel.locator("#qa-image-preview")).toBeFocused();
  const attachmentStatus = panel.locator('footer:has(> [role="status"])').filter({ hasText: "Image attached" });
  await expect(attachmentStatus).toHaveCSS("opacity", "1");
  await expect(capture.locator("[data-mark]")).toHaveCount(3);
  await expect(capture.locator("[data-mark] rect")).toHaveCount(1);
  await expect(capture.locator("[data-mark] polyline")).toHaveCount(3);
  await expect(capture).toBeInViewport({ ratio: 1 });
  const captured = await capture.locator("image").getAttribute("href");
  expect(captured).toMatch(/^data:image\/jpeg;base64,/);
  await attach.click();
  await expect(attachments).toBeVisible();
  await panel.getByRole("button", { name: "Upload image", exact: true }).setInputFiles({
    name: "reference.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect
    .poll(() => panel.getByAltText("Attached image").getAttribute("src"))
    .not.toBe(captured);
  await panel
    .getByLabel("Recording link", { exact: true })
    .fill("https://example.com/recording");
  await page.keyboard.press("Control+Enter");
  await expect(attachments).toBeVisible();
  await page.keyboard.press("Escape");
  // Focus returns to the menu's button a frame later; typing before then would go to the button.
  await expect(panel.locator('[aria-controls="qa-attachments"]')).toBeFocused();
  const comment = panel.locator("#qa-comment");
  const commentText = await comment.inputValue();
  await comment.evaluate((field) => {
    field.setSelectionRange(field.value.length, field.value.length);
  });
  await comment.press("Enter");
  await expect(comment).toHaveValue(commentText + "\n");
  await comment.fill(commentText);
  await comment.press("Control+Enter");
  await expect(drafts).toBeHidden();
};
