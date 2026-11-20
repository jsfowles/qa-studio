import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit, expect } from "@playwright/test";

const out = process.env.QA_CHECK_DIR || join(tmpdir(), "qa-studio-checks");
await mkdir(out, { recursive: true });
const bundle = await readFile(
  new URL("../dist/standalone/qa-studio.js", import.meta.url)
);
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review fixture</title>
<style>body{margin:0;background:#fbfaf8;color:#273144;font:16px system-ui}main{width:min(80vw,1000px);margin:80px auto}article{box-sizing:border-box;height:120px;padding:20px;border:1px solid #ddd;background:white}article+article{margin-top:40px}h1{font-size:22px;margin:0}p{margin:0}body{min-height:1600px}@media(max-width:600px){main{width:calc(100% - 32px);margin-top:40px}}</style></head><body><main><article id="first" tabindex="0"><h1>First block</h1></article><article id="second" tabindex="0"><p>Second block</p></article><section style="margin-top:100px"><h2 id="layout-heading" style="margin:0 0 60px;font-size:32px;line-height:40px"><span id="layout-text" style="position:relative;top:5px">A heading that wraps onto several lines on a narrow screen</span></h2><article id="layout-card">Card</article><h2 style="margin:60px 0"><span id="partial-text">Partial</span> heading text</h2><h2 style="margin:60px 0"><a href="#first"><span id="linked-text">Linked heading text</span></a></h2></section></main><script defer src="/qa-studio.js"></script></body></html>`;
const server = createServer((req, res) => {
  if (req.url === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }
  const js = req.url === "/qa-studio.js";
  res.setHeader("Content-Type", js ? "text/javascript" : "text/html");
  res.end(js ? bundle : html);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
const results = [];
const points = (value) => value.split(" ").map((p) => p.split(",").map(Number));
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
      const ctx = await browser.newContext({
        viewport: { width: 1284, height: 1000 },
      });
      await ctx.addInitScript(() =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text) => {
              if (window.qaCopyFail) throw new Error("Clipboard blocked");
              if (window.qaHoldCopy) await new Promise(done => { window.qaReleaseCopy = done; });
              window.qaCopy = text;
            },
          },
        })
      );
      const page = await ctx.newPage(),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(url);
      const panel = page.getByRole("complementary", { name: "QA Studio" });
      const rail = panel.getByRole("toolbar", { name: "QA Studio toolbar" });
      const drafts = panel.getByRole("region", { name: "Drafts", exact: true });
      const more = panel.getByRole("group", { name: "More tools", exact: true });
      const moreButton = rail.getByRole("button", { name: "More tools", exact: true });
      async function openDrafts(surface = panel) {
        const button = surface.getByRole("button", { name: /^Drafts/ });
        if (await button.getAttribute("aria-expanded") !== "true") await button.click();
      }
      async function openArchive() {
        await moreButton.click();
        await more.getByRole("button", { name: "Submitted rounds", exact: true }).click();
      }
      const draftsButton = rail.getByRole("button", { name: /^Drafts/ });
      const gapButton = rail.getByRole("button", { name: "Measure gap", exact: true });
      async function measureGap() {
        await gapButton.click();
      }
      async function archiveCount(surface) {
        return surface.evaluate(() => {
          const key = Object.keys(localStorage).find((item) => item.startsWith("qa-studio:rounds:"));
          return key ? JSON.parse(localStorage.getItem(key)).length : 0;
        });
      }
      await expect(rail).toBeVisible();
      await expect(gapButton).toBeVisible();
      await expect(draftsButton).toHaveCount(0);
      await expect(drafts).toBeHidden();
      const submit = rail.getByRole("button", { name: "Submit QA", exact: true });
      await expect(submit).toHaveCount(0);
      await moreButton.focus();
      await page.keyboard.press("Enter");
      await expect(more.getByRole("button", { name: "Hide pins", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(moreButton).toBeFocused();
      async function previewJson() {
        await page.evaluate(() => { window.qaCopyFail = true; });
        await panel.getByRole("button", { name: "Submit QA", exact: true }).click();
        await expect(panel.locator("#qa-json")).toBeVisible();
        const file = JSON.parse(await panel.locator("#qa-json").inputValue());
        await panel.getByRole("button", { name: "Cancel submission", exact: true }).click();
        await page.evaluate(() => { window.qaCopyFail = false; });
        return file;
      }

      await expect(
        panel.getByRole("button", { name: "Spacing", exact: true })
      ).toHaveCount(0);
      await panel.getByRole("button", { name: "Comment", exact: true }).click();
      await page.locator("#first").click({ position: { x: 100, y: 90 } });
      await expect(panel.getByRole("heading", { name: "Add comment", exact: true })).toBeVisible();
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
      const [appliesTo, widthRange] = await panel.locator(".scope-fields fieldset").evaluateAll(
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
      const arrow = page.locator(".page-layer [data-mark] polyline").first();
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
          .locator(".page-layer [data-mark]")
          .nth(1)
          .locator("polyline")
          .getAttribute("points")
      );
      expect(Math.abs(line[0][1] - line[1][1])).toBeLessThan(0.1);
      await panel.getByRole("button", { name: "Circle", exact: true }).click();
      await page.keyboard.down("Shift");
      await page.mouse.move(current.x + 300, current.y + 30);
      await page.mouse.down();
      await page.mouse.move(current.x + 360, current.y + 75);
      await page.mouse.up();
      await page.keyboard.up("Shift");
      const circle = page.locator(".page-layer ellipse");
      expect(await circle.getAttribute("rx")).toBe(
        await circle.getAttribute("ry")
      );
      await expect(
        panel.getByRole("button", { name: "Measure", exact: true })
      ).toHaveCount(0);
      const attach = panel.getByRole("button", { name: "Attach", exact: true });
      const attachments = panel.getByRole("group", { name: "Attachments", exact: true });
      const composerFields = panel.locator(".scope-fields");
      await expect(attachments).toBeHidden();
      await expect.poll(() => panel.locator(".panel-edit").evaluate(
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
      await panel
        .getByRole("button", { name: "Capture element", exact: true })
        .click();
      const capture = panel.getByRole("img", { name: "Captured element and markup", exact: true });
      await expect(capture).toBeVisible({ timeout: 20000 });
      await expect(attachments).toBeHidden();
      await expect(panel.locator(".image-preview")).toBeFocused();
      const attachmentStatus = panel.locator(".panel-status").filter({ hasText: "Image attached" });
      await expect(attachmentStatus).toHaveCSS("opacity", "1");
      await expect(capture.locator("[data-mark]")).toHaveCount(3);
      await expect(capture.locator("[data-mark] ellipse")).toHaveCount(1);
      await expect(capture.locator("[data-mark] polyline")).toHaveCount(3);
      await expect(capture).toBeInViewport({ ratio: 1 });
      const captured = await capture.locator("image").getAttribute("href");
      expect(captured).toMatch(/^data:image\/jpeg;base64,/);
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=",
        "base64"
      );
      await attach.click();
      await expect(attachments).toBeVisible();
      await panel.locator('input[type="file"]').setInputFiles({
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
      await panel.getByRole("button", { name: "Save comment", exact: true }).click();
      await expect(drafts).toBeHidden();
      await openDrafts();
      await expect(panel.locator(".draft-list > li")).toHaveCount(1);
      await expect(panel.getByRole("button", { name: /^Remove/ })).toHaveCount(
        0
      );
      await panel.getByRole("button", { name: "Edit", exact: true }).click();
      await panel
        .getByRole("button", { name: "Remove comment", exact: true })
        .click();
      await expect(panel.locator(".draft-list > li")).toHaveCount(0);
      await panel.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(panel.locator(".draft-list > li")).toHaveCount(1);
      await measureGap();
      await page.locator("#first").click({ position: { x: 100, y: 90 } });
      await page.locator("#second").click({ position: { x: 100, y: 90 } });
      const bar = page.getByRole("group", { name: "Gap controls" });
      await expect(bar).toContainText("Vertical: 40px");
      await bar.getByRole("button", { name: "Comment", exact: true }).click();
      await panel.locator("#qa-comment").fill("Reduce this gap.");
      await panel.getByRole("button", { name: "Save comment", exact: true }).click();
      await expect(panel.locator(".draft-list > li")).toHaveCount(2);
      const file = await previewJson();
      await expect(panel.locator(".draft-list > li")).toHaveCount(2);
      const item = file.batch.annotations.find((a) => a.video);
      expect(item.targets).toEqual({
        breakpoints: ["tablet", "desktop", "mobile"],
        min: 360,
        max: 1800,
      });
      expect(item.capture.viewport.width).toBe(1284);
      expect(item.video).toBe("https://example.com/recording");
      expect(item.screenshotNote).toBe("Uploaded reference image.");
      expect(item.imageType).toBe("upload");
      expect(item.marks.map((m) => m.kind)).toEqual([
        "arrow",
        "line",
        "circle",
      ]);
      expect(item.marks.every((m) => m.anchors?.length)).toBe(true);
      const gap = file.batch.annotations.find(
        (a) => a.comment === "Reduce this gap."
      ).marks[0];
      expect(gap.label).toContain("40px");
      expect(gap.anchors.map((a) => a.selector)).toEqual(["#first", "#second"]);
      await panel
        .getByRole("button", { name: "Edit", exact: true })
        .first()
        .click();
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
      await expect(panel.locator(".draft-list > li")).toHaveCount(2);
      await expect(page.locator(".pin")).toHaveCount(2);
      await moreButton.click();
      await more.getByRole("button", { name: "Hide pins", exact: true }).click();
      await expect(page.locator(".pin")).toHaveCount(0);
      await expect(panel.locator(".draft-list > li")).toHaveCount(2);
      await page.reload();
      await expect(rail).toBeVisible();
      await expect(page.locator(".pin")).toHaveCount(0);
      await moreButton.click();
      await more.getByRole("button", { name: "Show pins", exact: true }).click();
      await expect(
        panel.getByRole("button", { name: "Import JSON", exact: true })
      ).toHaveCount(0);
      await expect(panel.locator("#qa-import, #qa-import-file")).toHaveCount(0);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator(".pin")).toHaveCount(1);
      await page.setViewportSize({ width: 340, height: 844 });
      await expect(page.locator(".pin")).toHaveCount(0);
      const mobile = await browser.newPage({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      await mobile.goto(url);
      await expect(mobile.locator(".panel")).toHaveCount(0);
      await mobile
        .getByRole("button", { name: "Open QA Studio", exact: true })
        .click();
      const small = mobile.getByRole("complementary", { name: "QA Studio" });
      await expect(small.getByRole("toolbar")).toBeVisible();
      await expect(small.getByRole("region", { name: "Drafts", exact: true })).toBeHidden();
      await small.getByRole("button", { name: "Comment", exact: true }).click();
      await mobile.locator("#first").click({ position: { x: 100, y: 90 } });
      await small.locator("#qa-comment").fill("Mobile review");
      expect((await small.locator(".panel-edit").boundingBox()).height).toBeLessThanOrEqual(406);
      await mobile.screenshot({ path: join(out, `mobile-${engine}.png`) });
      await expect(mobile.locator(".panel .import-tools")).toHaveCount(0);
      for (const width of [320, 768]) {
        await mobile.setViewportSize({ width, height: 900 });
        const controls = small.locator(
          ".markup-tools button, .device-choices button, .width-fields input"
        );
        const boxes = await controls.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { width, height, left, right } = node.getBoundingClientRect();
            const body = node.closest(".panel-body").getBoundingClientRect();
            return { width, height, left, right, bodyLeft: body.left, bodyRight: body.right };
          })
        );
        expect(boxes).toHaveLength(11);
        expect(boxes.every((box) =>
          box.width >= 44 && box.height >= 44 &&
          box.left >= box.bodyLeft && box.right <= box.bodyRight
        )).toBe(true);
      }
      await mobile.close();
      await page.setViewportSize({ width: 1284, height: 1000 });
      for (const width of [1284,390]) {
        await page.setViewportSize({width,height:1000});
        for (const exact of [false,true]) {
          await measureGap();
          if(exact)await page.keyboard.down("Alt");
          await page.locator("#layout-text").hover();
          const sel=exact?"#layout-text":"#layout-heading";
          const h=await page.locator(sel).boundingBox();
          expect(Number(await page.locator(".target-outline").getAttribute("height"))).toBeCloseTo(h.height,1);
          await page.locator("#layout-text").click();
          if(exact)await page.keyboard.up("Alt");
          await page.locator("#layout-card").click({position:{x:10,y:10}});
          const a=await page.locator(sel).boundingBox(),c=await page.locator("#layout-card").boundingBox();
          const bar=page.getByRole("group",{name:"Gap controls"});
          await expect(bar).toContainText(`Vertical: ${Math.round((c.y-a.y-a.height)*10)/10}px`);
          await expect(bar.getByLabel("Gap targets")).toContainText(exact?"span#layout-text":"h2#layout-heading");
          await bar.getByRole("button",{name:"Comment",exact:true}).click();
          const note=`${exact?"Exact inline":"Layout heading"} gap at ${width}px`;
          await panel.locator("#qa-comment").fill(note);
          await panel.getByRole("button",{name:"Save comment",exact:true}).click();
          const exported = await previewJson();
          const item=exported.batch.annotations.find(a=>a.comment===note);
          expect(item.capture.selector).toBe(sel);expect(item.marks[0].anchors.map(a=>a.selector)).toEqual([sel,"#layout-card"]);
        }
      }
      for(const sel of ["#partial-text","#linked-text"]){
        await measureGap();
        await page.locator(sel).hover();const r=await page.locator(sel).boundingBox();
        expect(Number(await page.locator(".target-outline").getAttribute("height"))).toBeCloseTo(r.height,1);
        await page.getByRole("button",{name:"Close gap",exact:true}).click();
      }
      await page.setViewportSize({ width: 1284, height: 1000 });
      // A completed local submission closes a round, rather than exporting
      // the same drafts repeatedly. Archive copy never creates another round.
      await expect(panel.getByRole("button", { name: "Copy JSON", exact: true })).toHaveCount(0);
      const draftKeys = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith("qa-studio:file:")).map(k=>[k,localStorage.getItem(k)])));
      await panel.getByRole("button", { name: "Submit QA", exact: true }).click();
      await expect(panel.locator(".draft-list > li")).toHaveCount(0);
      expect(await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith("qa-studio:file:")).map(k=>[k,localStorage.getItem(k)])))).toEqual(draftKeys);
      const firstRound = await page.evaluate(() => JSON.parse(window.qaCopy));
      expect(firstRound.batch.round).toBe(1);
      expect(firstRound.batch.annotations.length).toBe(6);
      await expect(draftsButton).toHaveCount(0);
      await openArchive();
      await panel.getByRole("button", { name: "Copy Round 1 JSON", exact: true }).click();
      expect(await page.evaluate(() => JSON.parse(window.qaCopy))).toEqual(firstRound);
      await panel.getByRole("button", { name: "Comment", exact: true }).click();
      await page.locator("#first").click({ position: { x: 100, y: 90 } });
      await panel.locator("#qa-comment").fill("Only in the second round");
      await panel.getByRole("button", { name: "Save comment", exact: true }).click();
      await openDrafts();
      await panel.getByRole("button", { name: "Edit", exact: true }).click();
      await panel.getByRole("button", { name: "Remove comment", exact: true }).click();
      await expect(drafts).toBeHidden();
      await expect(panel.getByRole("button", { name: "Copy Round 1 JSON", exact: true })).toBeHidden();
      await expect(panel.getByRole("status")).toHaveText("Draft removed");
      await expect(submit).toHaveCount(0);
      const undo = panel.getByRole("button", { name: "Undo", exact: true });
      await expect(undo).toBeFocused();
      await openArchive();
      await expect(panel.getByRole("button", { name: "Copy Round 1 JSON", exact: true })).toBeVisible();
      await expect(undo).toBeHidden();
      await expect(panel.getByRole("heading", { name: "Submitted rounds", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(moreButton).toBeFocused();
      await undo.click();
      await expect(draftsButton).toHaveText("Drafts 1");
      await expect(submit).toBeEnabled();
      await openDrafts();
      await expect(panel.getByRole("button", { name: "Copy Round 1 JSON", exact: true })).toBeHidden();
      await panel.getByRole("button", { name: "Submit QA", exact: true }).click();
      await expect(panel.locator(".draft-list > li")).toHaveCount(0);
      const secondRound = await page.evaluate(() => JSON.parse(window.qaCopy));
      expect(secondRound.batch.round).toBe(2);
      expect(secondRound.batch.annotations.map(a => a.comment)).toEqual(["Only in the second round"]);
      expect(secondRound.batch.id).not.toBe(firstRound.batch.id);
      expect(secondRound.batch.annotations.every(a => !firstRound.batch.annotations.some(b => b.id === a.id))).toBe(true);
      await page.reload();
      await expect(drafts).toBeHidden();
      await expect(draftsButton).toHaveCount(0);
      await openArchive();
      await expect(panel.getByRole("heading", { name: "Submitted rounds", exact: true })).toBeVisible();
      await expect(panel.locator(".submitted-list > li")).toHaveCount(2);
      await expect(panel.locator(".draft-list > li")).toHaveCount(0);
      await expect(submit).toHaveCount(0);
      // Archive failure keeps all drafts, even when the clipboard succeeded.
      await panel.getByRole("button", { name: "Comment", exact: true }).click();
      await page.locator("#first").click({ position: { x: 100, y: 90 } });
      await panel.locator("#qa-comment").fill("Keep this if storage fails");
      await panel.getByRole("button", { name: "Save comment", exact: true }).click();
      await page.evaluate(() => {
        window.qaStore = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k,v) {
          if(k.startsWith("qa-studio:rounds:")) throw new DOMException("Full","QuotaExceededError");
          return window.qaStore.call(this,k,v);
        };
      });
      await panel.getByRole("button", { name: "Submit QA", exact: true }).click();
      await expect(panel.getByRole("alert")).toContainText("The round could not be saved");
      await expect(panel.locator(".draft-list > li")).toHaveCount(1);
      await page.evaluate(() => { Storage.prototype.setItem = window.qaStore; });
      // Clipboard failure offers explicit completion; cancelling keeps drafts.
      const pending = await previewJson();
      expect(pending.batch.round).toBe(3);
      await expect(panel.locator(".draft-list > li")).toHaveCount(1);
      // Both pages enter the same round. Concurrent submission is serialized.
      const other = await ctx.newPage();
      await other.goto(url + "other/");
      const otherPanel = other.getByRole("complementary", { name: "QA Studio" });
      await otherPanel.getByRole("button", { name: "Comment", exact: true }).click();
      await other.locator("#first").click({ position: { x: 100, y: 90 } });
      await otherPanel.locator("#qa-comment").fill("Another page, same round");
      await otherPanel.evaluate(panel => {
        const root = panel.getRootNode();
        const observer = new MutationObserver(() => {
          const button = root.querySelector("#qa-rail-submit:not([hidden]):enabled");
          if (!button) return;
          observer.disconnect();
          requestAnimationFrame(() => {
            const rect = button.getBoundingClientRect();
            const hit = root.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            window.qaSubmitReady = rect.width >= 44 && getComputedStyle(button).opacity === "1" && button.contains(hit);
          });
        });
        observer.observe(root, { subtree: true, childList: true, attributes: true });
      });
      await otherPanel.getByRole("button", { name: "Save comment", exact: true }).click();
      await Promise.all([
        panel.getByRole("button", { name: "Submit QA", exact: true }).click(),
        otherPanel.getByRole("button", { name: "Submit QA", exact: true }).click(),
      ]);
      await expect.poll(() => archiveCount(page)).toBe(3);
      await expect.poll(() => other.evaluate(() => window.qaSubmitReady)).toBe(true);
      await expect.poll(() => archiveCount(other)).toBe(3);
      await expect(panel.locator(".draft-list > li")).toHaveCount(0);
      await expect(otherPanel.locator(".draft-list > li")).toHaveCount(0);
      const rounds = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith("qa-studio:rounds:")))));
      expect(rounds.map(r => r.batch.round)).toEqual([3,2,1]);
      expect(rounds[0].batch.annotations.map(a=>a.comment).sort()).toEqual(["Another page, same round","Keep this if storage fails"]);
      await other.close();
      // Explicit manual completion closes the exact JSON shown on failure.
      await panel.getByRole("button", { name: "Comment", exact: true }).click();
      await page.locator("#first").click({ position: { x: 100, y: 90 } });
      await panel.locator("#qa-comment").fill("Finish after manual copy");
      await panel.getByRole("button", { name: "Save comment", exact: true }).click();
      await page.evaluate(() => { window.qaCopyFail = true; });
      await panel.getByRole("button", { name: "Submit QA", exact: true }).click();
      await expect(panel.locator("#qa-json")).toBeVisible();
      const manual = JSON.parse(await panel.locator("#qa-json").inputValue());
      await panel.getByRole("button", { name: "Finish submission", exact: true }).click();
      await expect(panel.locator(".draft-list > li")).toHaveCount(0);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith("qa-studio:rounds:"))))[0])).toEqual(manual);
      await page.evaluate(() => { window.qaCopyFail = false; });
      // An edit saved by another tab during clipboard work stays in drafts.
      await panel.getByRole("button", { name: "Comment", exact: true }).click();
      await page.locator("#first").click({ position: { x: 100, y: 90 } });
      await panel.locator("#qa-comment").fill("Snapshot sent in round five");
      await panel.getByRole("button", { name: "Save comment", exact: true }).click();
      const editor = await ctx.newPage();
      await editor.goto(url);
      const editorPanel = editor.getByRole("complementary", { name: "QA Studio" });
      await openDrafts(editorPanel);
      await editorPanel.getByRole("button", { name: "Edit", exact: true }).click();
      await editorPanel.locator("#qa-comment").fill("Newer edit stays active");
      await page.evaluate(() => { window.qaHoldCopy = true; });
      await panel.getByRole("button", { name: "Submit QA", exact: true }).click();
      await expect.poll(()=>page.evaluate(()=>typeof window.qaReleaseCopy)).toBe("function");
      const submitting = rail.getByRole("button", { name: "Submitting…", exact: true });
      await expect(submitting).toBeVisible();
      await expect(submitting).toHaveAttribute("aria-busy", "true");
      await editorPanel.getByRole("button", { name: "Save comment", exact: true }).click();
      await page.evaluate(() => { window.qaHoldCopy = false; window.qaReleaseCopy(); });
      await expect.poll(() => archiveCount(page)).toBe(5);
      await expect(panel.locator(".draft-list > li")).toHaveCount(1);
      await expect(panel.locator(".draft-list")).toContainText("Newer edit stays active");
      const fifth = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith("qa-studio:rounds:"))))[0]);
      expect(fifth.batch.annotations.map(a=>a.comment)).toEqual(["Snapshot sent in round five"]);
      await editor.close();
      // Saving an open edit after another tab archives its original snapshot
      // creates a next-round draft, without changing the submitted round.
      const late = await ctx.newPage();
      await late.goto(url);
      const latePanel = late.getByRole("complementary", { name: "QA Studio" });
      await openDrafts(latePanel);
      await latePanel.getByRole("button", { name: "Edit", exact: true }).click();
      await latePanel.locator("#qa-comment").fill("Edit saved after submission");
      await panel.getByRole("button", { name: "Submit QA", exact: true }).click();
      await expect.poll(() => archiveCount(page)).toBe(6);
      await latePanel.getByRole("button", { name: "Save comment", exact: true }).click();
      await expect(latePanel.locator(".draft-list")).toContainText("Edit saved after submission");
      await expect(panel.locator(".draft-list")).toContainText("Edit saved after submission");
      const sixth = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith("qa-studio:rounds:"))))[0]);
      expect(sixth.batch.annotations.map(a=>a.comment)).toEqual(["Newer edit stays active"]);
      // A genuine competing edit must still block replacement.
      await latePanel.getByRole("button", { name: "Edit", exact: true }).click();
      await latePanel.locator("#qa-comment").fill("Keep this conflicting edit open");
      await openDrafts();
      await panel.getByRole("button", { name: "Edit", exact: true }).click();
      await panel.locator("#qa-comment").fill("A different saved edit");
      await panel.getByRole("button", { name: "Save comment", exact: true }).click();
      await latePanel.getByRole("button", { name: "Save comment", exact: true }).click();
      await expect(latePanel.getByRole("alert")).toContainText("This comment changed in another tab");
      await expect(latePanel.locator("#qa-comment")).toHaveValue("Keep this conflicting edit open");
      await expect(panel.locator(".draft-list")).toContainText("A different saved edit");
      await late.close();
      await drafts.screenshot({ path: join(out, `panel-${engine}.png`) });
      await writeFile(
        join(out, `export-${engine}.json`),
        JSON.stringify(file, null, 2)
      );
      // Hold the caller's completion after the archive callback has returned.
      await page.evaluate(() => {
        const locks = navigator.locks;
        const request = locks.request;
        locks.request = async (...args) => {
          const result = await request.apply(locks, args);
          await new Promise((resolve) => {
            window.qaFinishArchive = () => {
              locks.request = request;
              resolve();
            };
          });
          return result;
        };
      });
      await rail.getByRole("button", { name: "Submit QA", exact: true }).click();
      await expect.poll(() => page.evaluate(() => typeof window.qaFinishArchive)).toBe("function");
      await expect(draftsButton).toHaveCount(0);
      const nextTab = await ctx.newPage();
      await nextTab.goto(url);
      const nextPanel = nextTab.getByRole("complementary", { name: "QA Studio" });
      await nextPanel.getByRole("button", { name: "Comment", exact: true }).click();
      await nextTab.locator("#first").click({ position: { x: 100, y: 90 } });
      await nextPanel.locator("#qa-comment").fill("Saved after archive completion");
      await nextPanel.getByRole("button", { name: "Save comment", exact: true }).click();
      await expect(rail.getByRole("button", { name: /^Drafts 1/ })).toBeVisible();
      await page.evaluate(() => window.qaFinishArchive());
      await openDrafts();
      await expect(drafts).toContainText("Saved after archive completion");
      await nextTab.close();

      expect(errors).toEqual([]);
      results.push({
        engine,
        pass: true,
        anchoredArrow: true,
        lineAndCircle: true,
        scopesAndRange: true,
        captureAndUpload: true,
        video: true,
        removeUndo: true,
        gap: true,
        headingLayoutSelection: true,
        exactInlineSelection: true,
        pinsToggle: true,
        importRemoved: true,
        failedDeletePreservesComment: true,
        submitClearsDrafts: true,
        separateRounds: true,
        archiveCopyAndReload: true,
        clipboardFailureKeepsDrafts: true,
        archiveFailureKeepsDrafts: true,
        crossPageConcurrentSubmit: true,
        submitReadyOnFirstFrame: true,
        submitDoesNotRewriteDraftRecords: true,
        manualCompletion: true,
        concurrentEditPreserved: true,
        editAfterSubmissionPreserved: true,
        competingEditRejected: true,
        syncAfterArchive: true,
        compactMobile: true,
        errors,
      });
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((done) => server.close(done));
}
await writeFile(join(out, "checks.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ out, results }, null, 2));
