import { expect } from "@playwright/test";
import { join } from "node:path";
import { desktopOptions, openDrafts, png } from "./widget.mjs";

export const checkImageRetries = async (browser, preview, copied, studio, { out, engine }) => {
  const previewUrl = preview.url();
  const imageFailures = [];
  const draftKey = await preview.evaluate(() => Object.keys(localStorage).find(key => key.startsWith("qa-studio:file:")));
  const access = await preview.evaluate(() => Object.entries(sessionStorage).find(([key]) => key.startsWith("qa-studio:access:")));
  for (const scenario of ["all-404", "mixed", "expanded"]) {
    const mixed = scenario !== "all-404";
    const label = `${scenario}-${engine === "chrome" ? "desktop-chrome" : "mobile-webkit"}`;
    const context = await browser.newContext(engine === "chrome" ? desktopOptions : {
      ...desktopOptions, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    });
    try {
      const retry = await context.newPage();
      await retry.goto(previewUrl);
      const statuses = mixed ? [204, 404, 503] : [404, 404];
      const drafts = statuses.map((_, index) => ({
        ...copied.batch.annotations[0],
        id: crypto.randomUUID(),
        comment: `Image ${index + 1}`,
        screenshot: `data:image/png;base64,${png.toString("base64")}`,
      }));
      await retry.evaluate(({ access, draftKey, drafts }) => {
        sessionStorage.setItem(...access);
        localStorage.setItem(draftKey, JSON.stringify({ version: 2, drafts }));
      }, { access, draftKey, drafts });
      await retry.reload();
      const widget = retry.getByRole("complementary", { name: "QA Studio" });
      if (engine === "webkit") await retry.getByRole("button", { name: "Open QA Studio", exact: true }).tap();
      await openDrafts(widget);
      drafts.forEach((draft, index) => studio.imageStatus.set(draft.id, statuses[index]));
      await widget.getByRole("button", { name: "Submit QA", exact: true }).click();
      const alert = widget.getByRole("alert");
      await expect(alert).toBeVisible();
      const message = await alert.innerText();
      const receipt = await widget.locator("#qa-round-receipt").isVisible();
      await retry.screenshot({ path: join(out, label + "-submit.png"), animations: "disabled" });
      const extra = { ...drafts[0], id: crypto.randomUUID(), comment: "Added before retry" };
      if (scenario === "expanded") {
        for (const draft of drafts) studio.owners.set(draft.id, "a".repeat(64));
        studio.owners.set(extra.id, "b".repeat(64));
        await retry.evaluate(({ draftKey, extra }) => {
          const saved = JSON.parse(localStorage.getItem(draftKey));
          saved.drafts.push(extra);
          localStorage.setItem(draftKey, JSON.stringify(saved));
        }, { draftKey, extra });
      }
      await retry.reload();
      if (engine === "webkit") await retry.getByRole("button", { name: "Open QA Studio", exact: true }).tap();
      await expect(widget.getByRole("toolbar")).toBeVisible();
      const remaining = await retry.evaluate(key => JSON.parse(localStorage.getItem(key)).drafts.length, draftKey);
      if (remaining) {
        await openDrafts(widget);
        await expect(widget.getByRole("region", { name: "Drafts", exact: true })).toBeVisible();
        await expect(widget.locator("#qa-drafts-panel ol > li")).toHaveCount(remaining);
      } else {
        await expect(widget.getByRole("button", { name: /^Drafts/ })).toHaveCount(0);
      }
      await retry.screenshot({ path: join(out, label + "-drafts.png"), animations: "disabled" });
      const attempts = drafts.map(item => studio.images.filter(image => image.pathname.endsWith("/" + item.id)).length);
      const observed = { message, receipt, remaining, attempts };
      console.log(label, JSON.stringify(observed));
      if (mixed) {
        let pendingAfterSplit;
        if (scenario === "expanded") {
          await widget.getByRole("button", { name: "Submit QA", exact: true }).click();
          await expect(alert).toContainText("Submit again to retry.");
          pendingAfterSplit = await retry.evaluate(key => JSON.parse(localStorage.getItem(key)).drafts.map(item => item.id), draftKey);
          await retry.reload();
          if (engine === "webkit") await retry.getByRole("button", { name: "Open QA Studio", exact: true }).tap();
          await openDrafts(widget);
          await retry.screenshot({ path: join(out, label + "-partial-reload.png"), animations: "disabled" });
          console.log(label + "-partial-reload", JSON.stringify({ pending: pendingAfterSplit.length }));
        }
        studio.imageStatus.delete(drafts[2].id);
        await widget.getByRole("button", { name: "Submit QA", exact: true }).click();
        await expect(widget.locator("#qa-round-receipt")).toBeVisible();
        await retry.screenshot({ path: join(out, label + "-recovery.png"), animations: "disabled" });
        const recovered = {
          receipt: await widget.locator("#qa-round-receipt").isVisible(),
          message: await alert.innerText(),
          attempts: drafts.map(item => studio.images.filter(image => image.pathname.endsWith("/" + item.id)).length),
        };
        console.log(label + "-retry", JSON.stringify(recovered));
        if (scenario === "expanded") {
          expect(pendingAfterSplit).toEqual(drafts.map(item => item.id));
          for (const [comment, owner] of studio.owners) {
            const requests = studio.images.filter(image => image.pathname.endsWith("/" + comment));
            expect(requests.length).toBe(comment === drafts[2].id ? 5 : 1);
            expect(requests.every(image => image.pathname.includes("/" + owner + "/"))).toBe(true);
          }
          expect(await retry.evaluate(key => JSON.parse(localStorage.getItem(key)).drafts, draftKey)).toEqual([]);
        }
        expect(recovered).toEqual({ receipt: true, message: "QA Studio couldn’t confirm 1 image.", attempts: [1, 1, scenario === "expanded" ? 5 : 3] });
      }
      expect(observed).toEqual({
        message: mixed ? expect.stringContaining("Submit again to retry.") : "QA Studio couldn’t confirm 2 images.",
        receipt: !mixed, remaining: mixed ? studio.owners.size || 3 : 0, attempts: mixed ? [1, 1, 2] : [1, 1],
      });
    } catch (error) {
      imageFailures.push(`${label}: ${error.message}`);
    } finally {
      studio.owners.clear();
      studio.imageStatus.clear();
      await context.close();
    }
  }
  return imageFailures;
};
