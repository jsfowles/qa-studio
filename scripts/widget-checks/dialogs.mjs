import { expect } from "@playwright/test";
import { desktopOptions, stubClipboard } from "./widget.mjs";

export const checkDialogs = async (browser, url, errors) => {
  const modalPage = await browser.newPage(desktopOptions);
  await modalPage.addInitScript(stubClipboard);
  modalPage.on("pageerror", (error) => errors.push(error.message));
  await modalPage.goto(new URL("/modal/", url).href);
  await modalPage.locator("#first").evaluate((article) => {
    article.insertAdjacentHTML("beforeend", `
      <button id="open-modal">Open popup</button>
      <dialog id="popup" style="overflow:hidden; transform:translateY(4px); padding:40px">
        <h2 id="modal-title">Popup heading</h2>
        <form method="dialog"><button>Close popup</button></form>
      </dialog>`);
    const dialog = article.querySelector("dialog");
    article.querySelector("#open-modal").addEventListener("click", () => dialog.showModal());
    dialog.addEventListener("click", (event) => {
      if ("closedBy" in dialog && dialog.closedBy === "any") return;
      const { left, top, right, bottom } = dialog.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right ||
          event.clientY < top || event.clientY > bottom) dialog.close();
    });
  });
  const modal = modalPage.locator("dialog");
  const modalOpen = modalPage.getByRole("button", { name: "Open popup", exact: true });
  const modalWidget = modalPage.getByRole("complementary", { name: "QA Studio" });
  const modalComment = modalWidget.getByRole("button", { name: "Comment", exact: true });
  await expect(modalComment).toBeVisible();
  const modalRail = modalWidget.getByRole("toolbar", { name: "QA Studio toolbar" });
  const pageRailBounds = await modalRail.boundingBox();
  await modalOpen.click();
  await expect(modal).toBeVisible();
  await modalComment.click({ timeout: 3000 });
  await expect(modal).toBeVisible();
  expect(await modalRail.boundingBox()).toEqual(pageRailBounds);
  const modalTitle = modal.getByRole("heading", { name: "Popup heading" });
  await modalTitle.hover();
  await expect.poll(() => modalPage.locator("[data-qa-outline]").boundingBox()).toEqual(await modalTitle.boundingBox());
  await modalTitle.evaluate((title) => { title.style.transform = "translateX(8px)"; });
  await expect.poll(() => modalPage.locator("[data-qa-outline]").boundingBox()).toEqual(await modalTitle.boundingBox());
  await modalTitle.click();
  const modalEditor = modalWidget.locator("#qa-comment");
  await expect(modalEditor).toBeFocused();
  await modalEditor.fill("Adjust this popup heading.");
  await modalWidget.getByRole("button", { name: "Save comment", exact: true }).click();
  await modalWidget.getByRole("button", { name: "Drafts 1", exact: true }).click();
  await modalWidget.getByRole("button", { name: "Copy JSON", exact: true }).click();
  const modalExport = await modalPage.evaluate(() => JSON.parse(window.qaCopy));
  expect(modalExport.batch.annotations[0].capture.selector).toBe("#modal-title");
  await modal.getByRole("button", { name: "Close popup", exact: true }).click();
  await expect(modal).toBeHidden();
  await modalComment.click();
  await modalPage.locator("#second p").click();
  await expect(modalEditor).toBeFocused();
  await modalPage.keyboard.press("Escape");
  await modalOpen.click();
  await modalComment.click();
  await modalPage.mouse.move(8, 8);
  const backdropOutline = modalPage.locator("[data-qa-outline]");
  await expect.poll(() => backdropOutline.boundingBox()).toEqual({ x: 0, y: 0, ...modalPage.viewportSize() });
  await expect(modalPage.getByText("Modal backdrop", { exact: true })).toBeVisible();
  await modalPage.mouse.click(8, 8);
  await expect(modalEditor).toBeFocused();
  await expect(modal).toBeVisible();
  await modalEditor.fill("Lighten the popup backdrop.");
  await modalWidget.getByRole("button", { name: "Reselect", exact: true }).click();
  await expect.poll(() => backdropOutline.boundingBox()).toEqual({ x: 0, y: 0, ...modalPage.viewportSize() });
  await modalPage.mouse.click(8, 8);
  await expect(modalEditor).toBeFocused();
  await expect(modalEditor).toHaveValue("Lighten the popup backdrop.");
  await modalWidget.getByRole("button", { name: "Save comment", exact: true }).click();
  await modalWidget.getByRole("button", { name: "Drafts 2", exact: true }).click();
  await modalWidget.getByRole("button", { name: "Copy JSON", exact: true }).click();
  const backdropExport = await modalPage.evaluate(() => JSON.parse(window.qaCopy));
  const backdrop = backdropExport.batch.annotations.find((item) => item.comment === "Lighten the popup backdrop.");
  expect(backdrop.capture).toMatchObject({
    selector: "#popup::backdrop",
    text: "Modal backdrop",
    rect: modalPage.viewportSize(),
  });
  const backdropPin = modalPage.getByRole("button", { name: /^Comment 2,.*Lighten the popup backdrop/ });
  await expect(backdropPin).toBeVisible();
  await modal.getByRole("button", { name: "Close popup", exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(backdropPin).toHaveCount(0);
  await modalOpen.click();
  await modalPage.mouse.click(48, 8);
  await expect(modal).toBeHidden();

  await modal.evaluate((node) => node.setAttribute("closedby", "any"));
  await modalOpen.click();
  await modalComment.click();
  await modalPage.mouse.click(8, 8);
  await expect(modalEditor).toBeFocused();
  await expect(modal).toHaveAttribute("closedby", "any");
  await expect(modal).toBeVisible();
  await modalPage.keyboard.press("Escape");
  await modalPage.mouse.click(48, 8);
  await expect(modal).toBeHidden();
  await modalPage.close();
};
