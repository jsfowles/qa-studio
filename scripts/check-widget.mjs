import { writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit, expect } from "@playwright/test";
import { startFixture } from "./widget-checks/fixture.mjs";
import { desktopOptions, stubClipboard, widgetOn } from "./widget-checks/widget.mjs";
import { checkDialogs } from "./widget-checks/dialogs.mjs";
import { checkSelection, checkInlineSelection } from "./widget-checks/selection.mjs";
import { checkComposer } from "./widget-checks/composer.mjs";
import { checkDrafts } from "./widget-checks/drafts.mjs";
import { checkExport } from "./widget-checks/export.mjs";
import { checkMobile, checkMotion } from "./widget-checks/layout.mjs";
import { checkSubmission } from "./widget-checks/submission.mjs";
import { checkImageRetries } from "./widget-checks/image-retries.mjs";
import { checkViewer } from "./widget-checks/viewer.mjs";

const out = process.env.QA_CHECK_DIR || join(tmpdir(), "qa-studio-checks");
await mkdir(out, { recursive: true });
const fixture = await startFixture();
const { server, url, studio } = fixture;
const results = [];
const imageFailures = [];
try {
  for (const [engine, type] of [
    ["chrome", chromium],
    ["webkit", webkit],
  ]) {
    const browser = await type.launch({
      headless: true,
      ...(engine === "chrome" ? { channel: "chrome" } : {}),
    });
    try {
      const errors = [];
      const run = { url, out, engine };
      await checkDialogs(browser, url, errors);

      const ctx = await browser.newContext(desktopOptions);
      await ctx.addInitScript(stubClipboard);
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(url);
      const widget = widgetOn(page);
      await checkSelection(page, widget, run);
      await checkComposer(page, widget);
      await checkDrafts(page, widget, run);
      await checkMobile(browser, run);
      await checkInlineSelection(page, widget);
      await checkExport(page, widget, run);
      await ctx.close();
      await checkMotion(browser, url, errors);

      const preview = await browser.newPage(desktopOptions);
      preview.on("pageerror", (e) => errors.push(e.message));
      const copied = await checkSubmission(preview, url, studio);
      const failures = await checkImageRetries(browser, preview, copied, studio, run);
      imageFailures.push(...failures);
      await checkViewer(preview, copied, fixture);
      studio.rounds.length = 0;
      await preview.close();
      expect(errors).toEqual([]);
      results.push({
        engine,
        pass: true,
        anchoredArrow: true,
        lineAndRectangle: true,
        scopesAndRange: true,
        captureAndUpload: true,
        recordingLinkAndOldDraft: true,
        removeUndo: true,
        gapToolRemoved: true,
        retiredMarkupDiscarded: true,
        exactInlineSelection: true,
        pinsToggle: true,
        importRemoved: true,
        plainTagCopiesOnly: true,
        signInAtSubmit: true,
        savedRoundViewer: true,
        failedDeletePreservesComment: true,
        copyKeepsDrafts: true,
        clipboardFailure: true,
        crossPageExport: true,
        noNetworkOnCopy: true,
        competingEditRejected: true,
        compactMobile: true,
        layoutMotion: true,
        deleteFromList: true,
        errors,
      });
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((done) => server.close(done));
}
if (imageFailures.length) throw new Error(imageFailures.join("\n"));
await writeFile(join(out, "checks.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ out, results }, null, 2));
