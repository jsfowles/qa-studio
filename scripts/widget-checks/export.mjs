import { expect } from "@playwright/test";
import { join } from "node:path";
import { openDrafts } from "./widget.mjs";

export const checkExport = async (page, widget, { url, out, engine }) => {
  const { panel, rail, drafts, draftItems, more, moreButton, draftsButton, copy, copyExport } = widget;
  const storageBefore = await page.evaluate(() => ({ ...localStorage }));
  const requests = [];
  page.on("request", (request) => requests.push(request.url()));
  const firstExport = await copyExport();
  expect(firstExport.batch.annotations).toHaveLength(2);
  await expect(rail.getByRole("button", { name: "Copy JSON", exact: true })).toHaveCount(0);
  await expect(drafts.getByRole("textbox", { name: "JSON", exact: true })).toHaveCount(0);
  expect(firstExport.prompt).toContain("<comments>");
  expect(firstExport.prompt).toContain(firstExport.batch.annotations[0].comment);
  expect(firstExport.prompt).toContain(firstExport.batch.annotations[0].capture.selector);
  await expect(drafts.getByRole("status")).toHaveText("JSON copied.");
  await expect(draftItems).toHaveCount(2);
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual(storageBefore);
  expect(requests).toEqual([]);

  await page.evaluate(() => { window.qaCopyFail = true; });
  await copy.click();
  const exportView = panel.getByRole("region", { name: "JSON export", exact: true });
  await expect(exportView.getByRole("alert")).toHaveText("Couldn’t copy automatically. Copy the selected text.");
  await expect(drafts).toBeHidden();
  const textbox = exportView.getByRole("textbox", { name: "JSON", exact: true });
  await expect(textbox).toBeFocused();
  const manual = await textbox.inputValue();
  expect(JSON.parse(manual).batch.annotations).toEqual(firstExport.batch.annotations);
  expect(await textbox.evaluate((field) => field.selectionEnd - field.selectionStart))
    .toBe(manual.length);
  await exportView.getByRole("button", { name: "Back to drafts" }).click();
  await expect(drafts).toBeVisible();
  await expect(draftItems).toHaveCount(2);
  await expect(drafts.getByRole("textbox", { name: "JSON", exact: true })).toHaveCount(0);

  await page.evaluate(() => { window.qaCopyFail = false; });
  await moreButton.click();
  await more.getByRole("button", { name: "View JSON", exact: true }).click();
  await expect(textbox).toBeFocused();
  const viewed = await textbox.inputValue();
  await exportView.getByRole("button", { name: "Copy JSON", exact: true }).click();
  await expect(exportView.getByRole("status")).toHaveText("JSON copied.");
  expect(await page.evaluate(() => window.qaCopy)).toBe(viewed);
  await exportView.getByRole("button", { name: "Back to drafts" }).click();

  const other = await page.context().newPage();
  await other.goto(url + "other/");
  const otherPanel = other.getByRole("complementary", { name: "QA Studio" });
  await otherPanel.getByRole("button", { name: "Comment", exact: true }).click();
  await other.locator("#first").click({ position: { x: 100, y: 90 } });
  await otherPanel.locator("#qa-comment").fill("Another page, same export");
  await otherPanel.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect(draftsButton).toHaveAccessibleName("Drafts 3");
  const allPages = await copyExport();
  expect(allPages.batch.annotations).toHaveLength(3);
  expect(allPages.batch.annotations.some((item) => item.comment === "Another page, same export")).toBe(true);
  await other.close();

  await page.reload();
  await expect(draftsButton).toHaveAccessibleName("Drafts 3");
  await openDrafts(panel);
  const late = await page.context().newPage();
  await late.goto(url);
  const latePanel = late.getByRole("complementary", { name: "QA Studio" });
  await openDrafts(latePanel);
  // A genuine competing edit must still block replacement.
  await latePanel.getByRole("button", { name: /^Edit comment \d+$/ }).first().click();
  await latePanel.locator("#qa-comment").fill("Keep this conflicting edit open");
  await openDrafts(panel);
  await panel.getByRole("button", { name: /^Edit comment \d+$/ }).first().click();
  await panel.locator("#qa-comment").fill("A different saved edit");
  await panel.getByRole("button", { name: "Save comment", exact: true }).click();
  await latePanel.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect(latePanel.getByRole("alert")).toContainText("This comment changed in another tab");
  await expect(latePanel.locator("#qa-comment")).toHaveValue("Keep this conflicting edit open");
  await expect(panel.locator("#qa-drafts-panel ol")).toContainText("A different saved edit");
  await late.close();
  await drafts.screenshot({ path: join(out, `panel-${engine}.png`) });
};
