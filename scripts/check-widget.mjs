import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit, expect } from "@playwright/test";

const out = process.env.QA_CHECK_DIR || join(tmpdir(), "qa-studio-checks");
await mkdir(out, { recursive: true });
const bundle = await readFile(
  new URL("../dist/embed/qa-studio.js", import.meta.url)
);
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review fixture</title>
<style>body{margin:0;background:#fbfaf8;color:#273144;font:16px system-ui}main{width:min(80vw,1000px);margin:80px auto}article{box-sizing:border-box;height:120px;padding:20px;border:1px solid #ddd;background:white}article+article{margin-top:40px}h1{font-size:22px;margin:0}p{margin:0}body{min-height:1600px}@media(max-width:600px){main{width:calc(100% - 32px);margin-top:40px}}</style></head><body><main><article id="first" tabindex="0"><h1>First block</h1></article><article id="second" tabindex="0"><p>Second block</p></article><section style="margin-top:100px"><h2 id="layout-heading" style="margin:0 0 60px;font-size:32px;line-height:40px"><span id="layout-text" style="position:relative;top:5px">A heading that wraps onto several lines on a narrow screen</span></h2><article id="layout-card">Card</article><h2 style="margin:60px 0"><span id="partial-text">Partial</span> heading text</h2><h2 style="margin:60px 0"><a href="#first"><span id="linked-text">Linked heading text</span></a></h2></section></main><script defer src="/qa-studio.js"></script></body></html>`;
// Pages under /project/ carry a project tag, and the server stands in for QA Studio.
const projectHtml = html.replace(
  '<script defer src="/qa-studio.js">',
  '<script defer src="/qa-studio.js" data-project="mangomint/mt-www" data-branch="jakef/grow-130-cards" data-deploy="6b08ee1f4b5ae7454f730a58" data-commit="975ab34c7">'
);
const studio = { access: 403, rounds: [], images: [], imageStatus: new Map(), owners: new Map() };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://fixture");
  const json = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  if (pathname === "/favicon.ico") return json(204);
  if (pathname === "/api/qa-submissions/access") {
    if (req.method === "POST") return json(200, { token: "test-grant", expires });
    return req.headers.authorization ? json(200, { expires }) : json(studio.access);
  }
  if (pathname === "/api/qa-submissions" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    studio.rounds.push({ authorization: req.headers.authorization, export: JSON.parse(body) });
    const comments = studio.rounds.at(-1).export.batch.annotations;
    const expanded = comments.some(item => studio.owners.get(item.id) === "b".repeat(64));
    const grouped = new URL(req.url, "http://fixture").searchParams.get("receipts") === "by-comment";
    return json(201, {
      id: (expanded ? "b" : "a").repeat(64), comments: comments.length,
      ...(expanded && grouped ? { rounds: Object.fromEntries(studio.owners) } : {}),
    });
  }
  if (pathname.startsWith("/api/qa-submissions/") && req.method === "PUT") {
    let bytes = 0;
    for await (const chunk of req) bytes += chunk.length;
    studio.images.push({ pathname, type: req.headers["content-type"], bytes });
    return json(studio.imageStatus.get(pathname.split("/").pop()) ?? 204);
  }
  const js = pathname === "/qa-studio.js";
  res.setHeader("Content-Type", js ? "text/javascript" : "text/html");
  res.end(js ? bundle : pathname.startsWith("/project/") ? projectHtml : html);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/sandbox/`;
const results = [];
const imageFailures = [];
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
      // Geometry is checked at rest, so these pages ask for reduced motion. Motion has its own check below.
      const options = {
        viewport: { width: 1284, height: 1000 },
        reducedMotion: "reduce",
      };
      const stubClipboard = () =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text) => {
              if (window.qaCopyFail) throw new Error("Clipboard blocked");
              window.qaCopy = text;
            },
          },
        });
      const ctx = await browser.newContext(options);
      await ctx.addInitScript(stubClipboard);
      const errors = [];
      const modalPage = await browser.newPage(options);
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

      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(url);
      const panel = page.getByRole("complementary", { name: "QA Studio" });
      const rail = panel.getByRole("toolbar", { name: "QA Studio toolbar" });
      const drafts = panel.getByRole("region", { name: "Drafts", exact: true });
      const draftItems = panel.locator("#qa-drafts-panel ol > li");
      const more = panel.getByRole("group", { name: "More tools", exact: true });
      const moreButton = rail.getByRole("button", { name: "More tools", exact: true });
      async function openDrafts(surface = panel) {
        const button = surface.getByRole("button", { name: /^Drafts/ });
        if (await button.getAttribute("aria-expanded") !== "true") await button.click();
      }
      const draftsButton = rail.getByRole("button", { name: /^Drafts/ });
      const gapButton = rail.getByRole("button", { name: "Measure gap", exact: true });
      await expect(rail).toBeVisible();
      await expect(gapButton).toHaveCount(0);
      const commentButton = rail.getByRole("button", { name: "Comment", exact: true });
      await expect(commentButton).toHaveAttribute("aria-keyshortcuts", "C");
      const shortcutHint = commentButton.locator("kbd");
      await expect(shortcutHint).toBeVisible();
      await expect(shortcutHint).toHaveText("C");
      await commentButton.focus();
      await page.keyboard.press("ArrowRight");
      await expect(moreButton).toBeFocused();
      await expect(draftsButton).toHaveCount(0);
      await expect(drafts).toBeHidden();
      const copy = drafts.getByRole("button", { name: "Copy JSON", exact: true });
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
      const copyExport = async () => {
        await openDrafts();
        // A tag that names no project copies JSON and offers nothing to send.
        await expect(panel.getByRole("button", { name: "Submit QA", exact: true })).toHaveCount(0);
        await copy.click();
        await expect(drafts.getByRole("status")).toHaveText("JSON copied.");
        return page.evaluate(() => JSON.parse(window.qaCopy));
      };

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
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=",
        "base64"
      );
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
      await openDrafts();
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
      await openDrafts();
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
      expect(file.prompt).toContain("Recording: https://example.com/recording");
      expect(file.prompt).not.toContain("old-recording.mp4");
      expect(item).not.toHaveProperty("screenshotNote");
      expect(item.imageFrame).toEqual({ rect: item.capture.rect });
      expect(item.imageType).toBe("upload");
      expect(item.marks.map((m) => m.kind)).toEqual(["arrow", "line", "rectangle"]);
      const [start, end] = item.marks.find((mark) => mark.kind === "rectangle").points;
      expect([Math.abs(end.x - start.x), Math.abs(end.y - start.y)]).toEqual([60, 45]);
      expect(file.prompt).toContain("- rectangle at ");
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
      expect(file.prompt).not.toContain("- measure at ");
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
      const mobile = await browser.newPage({
        reducedMotion: "reduce",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      await mobile.goto(url);
      await expect(mobile.getByRole("complementary")).toHaveCount(0);
      await mobile
        .getByRole("button", { name: "Open QA Studio", exact: true })
        .click();
      const small = mobile.getByRole("complementary", { name: "QA Studio" });
      await expect(small.getByRole("toolbar")).toBeVisible();
      await expect(small.getByRole("region", { name: "Drafts", exact: true })).toBeHidden();
      const mobileComment = small.getByRole("button", { name: "Comment", exact: true });
      await expect(mobileComment.locator("kbd")).toBeHidden();
      await mobileComment.tap();
      const tapHint = mobile.getByText("Tap an element to comment", { exact: true });
      await expect(tapHint).toBeVisible();
      await expect(mobile.getByText("Click an element to comment", { exact: true })).toBeHidden();
      await mobile.screenshot({ path: join(out, `tap-${engine}.png`) });
      await mobile.locator("#first").tap({ position: { x: 100, y: 90 } });
      await expect(tapHint).toBeHidden();
      await small.locator("#qa-comment").fill("Mobile review");
      expect((await small.locator("#qa-comment-panel").boundingBox()).height).toBeLessThanOrEqual(406);
      await mobile.screenshot({ path: join(out, `mobile-${engine}.png`) });
      await expect(small.locator("#qa-import, #qa-import-file")).toHaveCount(0);
      for (const width of [320, 768]) {
        await mobile.setViewportSize({ width, height: 900 });
        const controls = small.locator(
          '[aria-label="Markup and attachments"] button, #qa-scope button, #qa-scope input'
        );
        const boxes = await controls.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { width, height, left, right } = node.getBoundingClientRect();
            const body = node.closest("#qa-comment-form").parentElement.getBoundingClientRect();
            return { width, height, left, right, bodyLeft: body.left, bodyRight: body.right };
          })
        );
        expect(boxes).toHaveLength(10);
        expect(boxes.every((box) =>
          box.width >= 44 && box.height >= 44 &&
          box.left >= box.bodyLeft && box.right <= box.bodyRight
        )).toBe(true);
      }
      await mobile.close();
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

      const other = await ctx.newPage();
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
      await openDrafts();
      const late = await ctx.newPage();
      await late.goto(url);
      const latePanel = late.getByRole("complementary", { name: "QA Studio" });
      await openDrafts(latePanel);
      // A genuine competing edit must still block replacement.
      await latePanel.getByRole("button", { name: /^Edit comment \d+$/ }).first().click();
      await latePanel.locator("#qa-comment").fill("Keep this conflicting edit open");
      await openDrafts();
      await panel.getByRole("button", { name: /^Edit comment \d+$/ }).first().click();
      await panel.locator("#qa-comment").fill("A different saved edit");
      await panel.getByRole("button", { name: "Save comment", exact: true }).click();
      await latePanel.getByRole("button", { name: "Save comment", exact: true }).click();
      await expect(latePanel.getByRole("alert")).toContainText("This comment changed in another tab");
      await expect(latePanel.locator("#qa-comment")).toHaveValue("Keep this conflicting edit open");
      await expect(panel.locator("#qa-drafts-panel ol")).toContainText("A different saved edit");
      await late.close();
      await drafts.screenshot({ path: join(out, `panel-${engine}.png`) });
      await writeFile(
        join(out, `export-${engine}.json`),
        JSON.stringify(file, null, 2)
      );
      // Comment and Cancel share a footprint even with motion enabled.
      const moving = await browser.newPage({ viewport: { width: 1284, height: 1000 } });
      moving.on("pageerror", (e) => errors.push(e.message));
      await moving.goto(url);
      const movingRail = moving.getByRole("toolbar", { name: "QA Studio toolbar" });
      const atRest = async () => {
        await moving.waitForFunction(() => {
          const shadow = document.getElementById("qa-studio-root").shadowRoot;
          return !shadow.getAnimations().length && !shadow.querySelector("[data-motion-busy]");
        });
        return movingRail.boundingBox();
      };
      await expect(movingRail).toBeVisible();
      const idleRail = await atRest();
      await moving.getByRole("button", { name: "Comment", exact: true }).click();
      const pickingRail = await atRest();
      expect(pickingRail).toEqual(idleRail);
      const title = moving.locator("#first h1");
      await title.hover();
      await expect.poll(() => moving.locator("[data-qa-outline]").boundingBox()).toEqual(await title.boundingBox());
      await moving.keyboard.press("Escape");
      expect((await atRest()).width).toBeCloseTo(idleRail.width, 0);
      await moving.close();
      const preview = await (await browser.newContext({ viewport: { width: 1284, height: 1000 }, reducedMotion: "reduce" })).newPage();
      preview.on("pageerror", (e) => errors.push(e.message));
      await preview.addInitScript(() =>
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.qaCopy = text; } } })
      );
      const previewUrl = new URL("/project/", url).href;
      await preview.goto(previewUrl);
      const signedOut = preview.getByRole("complementary", { name: "QA Studio" });
      await signedOut.getByRole("button", { name: "Comment", exact: true }).click();
      await preview.locator("#first").click({ position: { x: 100, y: 90 } });
      await signedOut.locator("#qa-comment").fill("Sent after signing in.");
      await signedOut.getByRole("button", { name: "Save comment", exact: true }).click();
      await openDrafts(signedOut);
      await signedOut.getByRole("button", { name: "Copy JSON", exact: true }).click();
      const copied = await preview.evaluate(() => JSON.parse(window.qaCopy));
      expect(copied.project).toMatchObject({ id: "mangomint/mt-www", branch: "jakef/grow-130-cards" });
      const submit = signedOut.getByRole("button", { name: "Submit QA", exact: true });

      studio.access = 403;
      await submit.click();
      await expect(signedOut.getByRole("alert")).toContainText("isn’t connected to mangomint/mt-www");
      expect(studio.rounds).toHaveLength(0);

      studio.access = 401;
      await submit.click();
      await preview.waitForURL(/\/widget\/sign-in\?/);
      const signIn = new URL(preview.url()).searchParams;
      expect(signIn.get("project")).toBe("mangomint/mt-www");
      expect(signIn.get("target")).toBe(previewUrl);
      expect(signIn.get("challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);

      await preview.goto(previewUrl + "#qaStudioCode=" + "c".repeat(43));
      const back = preview.getByRole("complementary", { name: "QA Studio" });
      await expect(back.locator("#qa-round-receipt")).toContainText("1 comment sent to QA Studio.");
      expect(preview.url()).toBe(previewUrl);
      expect(studio.rounds).toHaveLength(1);
      expect(studio.rounds[0].authorization).toBe("Bearer test-grant");
      expect(studio.rounds[0].export.project).toMatchObject({ branch: "jakef/grow-130-cards", deploy: "6b08ee1f4b5ae7454f730a58", commit: "975ab34c7" });
      expect(studio.rounds[0].export.batch.annotations.map((item) => item.comment)).toEqual(["Sent after signing in."]);
      expect(await preview.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("qa-studio:file:")).map((key) => JSON.parse(localStorage.getItem(key)).drafts.length))).toEqual([0]);
      const draftKey = await preview.evaluate(() => Object.keys(localStorage).find(key => key.startsWith("qa-studio:file:")));
      const access = await preview.evaluate(() => Object.entries(sessionStorage).find(([key]) => key.startsWith("qa-studio:access:")));
      for (const scenario of ["all-404", "mixed", "expanded"]) {
        const mixed = scenario !== "all-404";
        const label = `${scenario}-${engine === "chrome" ? "desktop-chrome" : "mobile-webkit"}`;
        const context = await browser.newContext(engine === "chrome" ? options : {
          ...options, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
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
      studio.rounds.length = 0;
      await preview.context().close();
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
