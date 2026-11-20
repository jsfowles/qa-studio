import { chromium, webkit, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.env.QA_STUDIO_URL || "http://127.0.0.1:4318";
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname))
  throw new Error("This check creates demo rounds and only runs on localhost.");
const out = process.env.QA_STUDIO_CHECK_DIR || join(tmpdir(), "qa-studio-central-checks");
await mkdir(out, { recursive: true });
for (const server of [base, process.env.QA_WIDGET_URL].filter(Boolean)) {
  for (const path of ["/.data/local-secrets.json","/@fs/"+process.cwd()+"/.data/local-secrets.json"]) {
    const response = await fetch(server+path);
    if (response.ok) {
      // Static previews return their app shell for unknown paths.
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(await response.text()).toBe(await fetch(server + "/").then(res => res.text()));
    } else expect([403,404]).toContain(response.status);
  }
}
const results = [];
const protectedMode = process.env.QA_PROTECTED === "1";
const submitBase = process.env.QA_SUBMIT_URL || "";
const authSubmitBase = process.env.QA_AUTHENTICATED_SUBMIT_URL || "";
const storageMode = !submitBase && !authSubmitBase;
const inlineSubmit = storageMode || Boolean(authSubmitBase);
const localPreview = new URL(base);
localPreview.hostname = localPreview.hostname === "localhost" ? "127.0.0.1" : "localhost";
for (const endpoint of [submitBase, authSubmitBase].filter(Boolean)) {
  if (!["localhost", "127.0.0.1"].includes(new URL(endpoint).hostname)) throw new Error("Submission checks only run on localhost.");
}
for (const [engine, type] of [["chrome",chromium],["webkit",webkit]]) {
  const browser = await type.launch({headless:true,...(engine==="chrome"?{channel:"chrome"}:{})});
  let step = "open", ctx;
  try {
    ctx = await browser.newContext({viewport:{width:1440,height:1000}});
    await ctx.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.qaCopy=text;}}}));
    const errors = [], crossOriginApi = [];
    if (protectedMode || storageMode) ctx.on("request", request => {
      if (request.url().startsWith(base + "/api/") && !new URL(request.url()).pathname.startsWith("/api/local-submissions/") && !request.isNavigationRequest()) {
        try { if (new URL(request.frame().url()).origin !== new URL(base).origin) crossOriginApi.push(new URL(request.url()).pathname); } catch {}
      }
    });
    ctx.on("page",page=>page.on("pageerror",e=>errors.push(e.message)));
    const page = await ctx.newPage();
    await page.goto(base+"/?live=1");
    await expect(page.getByRole("heading",{name:"Review desk",exact:true})).toBeVisible();
    const theme = page.getByRole("group", { name: "Theme", exact: true });
    const dark = theme.getByRole("button", { name: "Dark", exact: true });
    await dark.click();
    await page.reload();
    await expect(dark).toHaveAttribute("aria-pressed", "true");
    const desk = page.getByRole("region", { name: "Submitted rounds" });
    await expect(page.getByRole("button", { name: "New project", exact: true })).toBeEnabled();
    step = "project";
    const projectName = engine==="chrome"?"Demo website":"Demo help center";
    const projectLink = page.locator(".nav-row").filter({hasText:projectName}).first();
    if(await projectLink.count()) await projectLink.click();
    else {
      await page.getByRole("button",{name:"New project",exact:true}).click();
      await page.getByLabel("Project name",{exact:true}).fill(projectName);
      await page.getByLabel("Repository name (optional)",{exact:true}).fill("initial-site");
      await page.getByLabel("Preview URL",{exact:true}).fill(base+"/prototype/");
      await page.getByRole("button",{name:"Create project",exact:true}).click();
    }
    await expect(page.getByRole("heading",{name:projectName,exact:true})).toBeVisible();
    const projectId = new URL(page.url()).searchParams.get("project");
    const before = await page.locator(".desk-round-list > li").count();
    await page.getByText("Connect this project",{exact:true}).click();
    await page.getByLabel("Repository name (optional)",{exact:true}).fill("demo-site");
    const other = inlineSubmit || engine === "webkit" ? (process.env.QA_WIDGET_URL || (storageMode ? localPreview.origin : "")) : "";
    const usePreview = Boolean(other || protectedMode || inlineSubmit);
    if (usePreview) {
      const params = new URLSearchParams({ qaProject: projectId, studio: base });
      if (protectedMode) params.set("protected", "1");
      if (submitBase) params.set("submit", submitBase);
      if (authSubmitBase) params.set("authenticatedSubmit", authSubmitBase);
      await page.getByLabel("Preview URL",{exact:true}).fill(`${other || base}/prototype/?${params}`);
      await page.locator(".preview-settings textarea").fill(other ? `${base}\n${other}` : base);
    }
    await page.getByRole("button",{name:"Save preview settings",exact:true}).click();
    await expect(page.getByRole("status").filter({ hasText: "Preview settings saved" })).toBeVisible();
    const repo = page.getByRole("group",{name:"demo-site",exact:true});
    await expect(repo.getByRole("link",{name:new RegExp(projectName)})).toHaveAttribute("aria-current","page");
    await repo.getByRole("link",{name:/^demo-site\b/}).click();
    await expect(page.getByRole("heading",{name:"demo-site",exact:true})).toBeVisible();
    await expect(repo.getByRole("link",{name:/^demo-site\b/})).toHaveAttribute("aria-current","page");
    await repo.getByRole("link",{name:new RegExp(projectName)}).click();
    await expect(page.getByRole("navigation",{name:"Breadcrumb"}).getByRole("link",{name:"demo-site",exact:true})).toBeVisible();
    await page.getByText("Connect this project",{exact:true}).click();
    const siteOpen = ctx.waitForEvent("page");
    await page.getByRole("link",{name:usePreview?"Open preview":"Try the widget",exact:true}).click();
    const site = await siteOpen; await site.waitForLoadState();
    const panel = site.getByRole("complementary",{name:"QA Studio"});
    await expect(panel.getByRole("toolbar")).toBeVisible();
    await expect(panel.getByRole("button",{name:"Import JSON",exact:true})).toHaveCount(0);
    await expect(panel.locator(".tool-row").first().getByRole("button",{name:"Gap",exact:true})).toHaveCount(0);
    if (protectedMode && !inlineSubmit) {
      await expect(panel.getByRole("button", {name:"Comment", exact:true})).toBeEnabled();
      await expect(panel.getByRole("button", {name:"Connect to QA Studio", exact:true})).toHaveCount(0);
      expect(ctx.pages()).toHaveLength(2);
    }
    async function connectWidget(widget) {
      const [connection] = await Promise.all([
        ctx.waitForEvent("page"), widget.getByRole("button", { name: "Connect to QA Studio", exact: true }).click(),
      ]);
      if (storageMode) await expect(connection).toHaveURL(url => url.pathname === "/connect" && url.searchParams.get("storage") === "1");
      const closed = connection.waitForEvent("close");
      await connection.getByRole("button", { name: "Connect preview", exact: true }).click();
      await expect(widget.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
      await closed;
    }
    if (inlineSubmit) {
      step = "connect before reviewing";
      await expect(panel.getByRole("button", { name: "Comment", exact: true })).toHaveCount(0);
      await connectWidget(panel);
      await site.reload();
      await expect(panel.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
      expect(ctx.pages()).toHaveLength(2);
    }
    if (authSubmitBase) {
      const wrongSite = await ctx.newPage();
      const wrongUrl = new URL(site.url());
      wrongUrl.searchParams.set("authenticatedSubmit", base);
      await wrongSite.goto(wrongUrl.href);
      const wrongPanel = wrongSite.getByRole("complementary", { name: "QA Studio" });
      const [wrongAuth] = await Promise.all([
        ctx.waitForEvent("page"), wrongPanel.getByRole("button", { name: "Connect to QA Studio", exact: true }).click(),
      ]);
      await wrongAuth.getByRole("button", { name: "Connect preview", exact: true }).click();
      await expect(wrongPanel.getByRole("alert")).toHaveText("This submission receiver does not match QA Studio.");
      await wrongSite.close();
    }
    step = "annotate";
    await panel.getByRole("button",{name:"More tools",exact:true}).click();
    const [win] = await Promise.all([
      ctx.waitForEvent("page"), panel.getByRole("button",{name:"Open in window",exact:true}).click(),
    ]);
    await win.waitForLoadState();
    const tools=win.getByRole("complementary",{name:"QA Studio"});
    await tools.getByRole("button",{name:"Comment",exact:true}).click();
    await site.locator("#intro-title").click({position:{x:20,y:10}});
    const comment = engine==="chrome"?"Demo: add a little space below this heading":"Demo: check this heading on mobile and tablet";
    await tools.locator("#qa-comment").fill(comment);
    await tools.getByRole("button",{name:engine==="chrome"?"High":"Medium",exact:true}).click();
    await tools.getByRole("button",{name:"Mobile",exact:true}).click();
    await tools.getByRole("button",{name:"Arrow",exact:true}).click();
    const box=await site.locator("#intro-title").boundingBox();
    await site.mouse.move(box.x+20,box.y+10);await site.mouse.down();await site.mouse.move(box.x+180,box.y+20);await site.mouse.up();
    await tools.getByRole("button",{name:"Attach",exact:true}).click();
    await tools.getByRole("button",{name:"Capture element",exact:true}).click();
    await expect(tools.getByRole("img",{name:"Captured element and markup",exact:true})).toBeVisible();
    await tools.screenshot({path:join(out,`popup-${engine}.png`)});
    await tools.getByRole("button",{name:"Save comment",exact:true}).click();
    await expect(tools.locator(".draft-list li")).toHaveCount(1);
    await expect(tools.getByRole("link",{name:"Open QA Studio",exact:true})).toHaveCount(0);
    const pagesBeforeSubmit = ctx.pages().length;
    step = "submit";
    let failedRoundId, retryRoundId;
    let submitWindows = 0;
    const countSubmitWindow = () => submitWindows++;
    if (inlineSubmit) {
      ctx.on("page", countSubmitWindow);
      const submitPath = storageMode ? base + "/api/local-submissions/**" : authSubmitBase + "/api/submit";
      const isSubmit = req => req.method() === (storageMode ? "PUT" : "POST");
      const failOnce = async route => {
        if (!isSubmit(route.request())) return route.continue();
        failedRoundId = route.request().postDataJSON().id;
        await route.fulfill({ status: 503, headers: { "Access-Control-Allow-Origin": new URL(site.url()).origin }, json: { error: "Try submitting again." } });
        await ctx.unroute(submitPath, failOnce);
      };
      await ctx.route(submitPath, failOnce);
      await tools.getByRole("button",{name:"Submit QA",exact:true}).click();
      await expect(tools.getByRole("alert")).toBeVisible();
      await expect(tools.locator(".draft-list li")).toHaveCount(1);
      await ctx.route(submitPath, async route => {
        if (isSubmit(route.request())) retryRoundId = route.request().postDataJSON().id;
        await route.continue();
      });
    }
    await tools.getByRole("button",{name:"Submit QA",exact:true}).click();
    if (!inlineSubmit) await tools.getByLabel("Round title",{exact:true}).fill(engine==="chrome"?"Demo QA round":"Demo responsive review");
    let releaseSubmit;
    if (submitBase) {
      await win.emulateMedia({ reducedMotion: engine === "webkit" ? "reduce" : "no-preference" });
      const waiting = new Promise(resolve => { releaseSubmit = resolve; });
      await ctx.route(submitBase + "/api/submit", async route => {
        if (route.request().method() === "POST") await waiting;
        await route.continue();
      });
    }
    try {
      if (!inlineSubmit) await tools.getByRole("button",{name:"Submit round",exact:true}).click();
      if (submitBase) {
        const submitting = tools.getByRole("button",{name:"Submitting…",exact:true});
        await expect(submitting).toBeDisabled();
        await expect(submitting).toHaveAttribute("aria-busy","true");
        await expect(submitting.locator(".submit-spinner"))
          .toHaveCSS("animation-name", engine === "webkit" ? "none" : "qa-submit-spin");
        expect(ctx.pages()).toHaveLength(pagesBeforeSubmit);
        await tools.screenshot({path:join(out,`submitting-${engine}.png`)});
      }
    } finally {
      releaseSubmit?.();
    }
    await expect(tools.getByRole("status")).toHaveText("Round submitted");
    if (inlineSubmit) {
      expect(failedRoundId).toBeTruthy();
      expect(retryRoundId).toBe(failedRoundId);
      expect(submitWindows).toBe(0);
      expect(ctx.pages()).toHaveLength(pagesBeforeSubmit);
      ctx.off("page", countSubmitWindow);
      await tools.screenshot({path:join(out,`inline-submitted-${engine}.png`)});
    }
    await expect(tools.locator(".panel-status")).toHaveCount(0, {timeout:8000});
    if (submitBase) expect(ctx.pages()).toHaveLength(pagesBeforeSubmit);
    await expect(tools.getByText(/^Submitted rounds/)).toHaveCount(0);
    await win.close();await expect(panel.getByRole("toolbar")).toBeVisible();
    await expect(panel.locator(".draft-list li")).toHaveCount(0);
    step = "review";
    await page.getByRole("button",{name:"Refresh rounds",exact:true}).click();
    await expect(page.locator(".desk-round-list > li")).toHaveCount(before+1);
    await page.locator(".desk-round-title").first().click();
    await expect(page.getByText(comment,{exact:true})).toBeVisible();
    await expect(page.getByRole("button",{name:"Copy round for agent",exact:true})).toHaveCount(0);
    step = "open saved round while the desk is loading";
    const identity = Promise.withResolvers();
    const roundList = Promise.withResolvers();
    const waitForIdentity = async route => { await identity.promise; await route.continue(); };
    const waitForList = async route => { await roundList.promise; await route.continue(); };
    await page.route(base + "/api/me", waitForIdentity);
    await page.route(base + "/api/rounds", waitForList);
    try {
      const detailReady = page.waitForResponse(response => new URL(response.url()).pathname.startsWith("/api/batches/") && response.ok());
      await page.reload();
      await detailReady;
      await expect(page.getByText(comment,{exact:true})).toHaveCount(0);
      identity.resolve();
      await expect(page.getByText(comment,{exact:true})).toBeVisible();
    } finally {
      identity.resolve();
      roundList.resolve();
      await page.unroute(base + "/api/me", waitForIdentity);
      await page.unroute(base + "/api/rounds", waitForList);
    }
    await page.getByText("On the page",{exact:false}).click();
    await page.screenshot({path:join(out,`detail-${engine}.png`),fullPage:true});
    const reviewedUrl = page.url();
    step = "approve";
    const handoff = page.getByRole("region", { name: "Agent handoff" });
    await handoff.getByRole("button",{name:"Approve round",exact:true}).click();
    const copyRound = handoff.getByRole("button", { name: "Copy round for agent", exact: true });
    await page.route("**/api/batches/*/json", route => route.fulfill({
      status: 503,
      json: { error: "Round export is temporarily unavailable." },
    }), { times: 1 });
    await copyRound.click();
    await expect(handoff.getByRole("alert")).toHaveText("Round export is temporarily unavailable.");
    await copyRound.click();
    await expect(handoff.getByRole("alert")).toHaveCount(0);
    await expect(handoff.getByRole("status")).toHaveText("Round copied. Paste it into your agent.");
    await expect.poll(()=>page.evaluate(()=>typeof window.qaCopy)).toBe("string");
    const file=await page.evaluate(()=>JSON.parse(window.qaCopy));
    expect(file.format).toBe("qa-studio");expect(file.batch.annotations).toHaveLength(1);
    expect(file.batch.annotations[0].comment).toBe(comment);
    if (inlineSubmit) {
      const authorEmail = await page.evaluate(async id => {
        const token = sessionStorage.getItem("qa-studio:inbox:token");
        const round = await fetch(`/api/batches/${id}`, { headers: { Authorization: `Bearer ${token}` } }).then(response => response.json());
        return round.author?.email;
      }, retryRoundId);
      expect(authorEmail).toBe("reviewer@local.test");
    }
    expect(file.batch.annotations[0].marks).toHaveLength(1);expect(file.batch.annotations[0].screenshot).toBeTruthy();
    await page.reload();await expect(page.getByRole("button",{name:"Copy round for agent",exact:true})).toBeVisible();
    await page.getByRole("link",{name:"All rounds",exact:true}).first().click();
    await expect(desk.getByRole("listitem").first()).toBeVisible();
    await desk.getByRole("button",{name:"Needs approval",exact:true}).click();
    await expect(desk.locator(".status-approved")).toHaveCount(0);
    await desk.getByRole("button",{name:"All rounds",exact:true}).click();
    await page.getByRole("searchbox",{name:"Search rounds"}).fill("no-matching-demo-round");
    await expect(page.getByRole("heading",{name:"No matching rounds",exact:true})).toBeVisible();
    await page.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: /^All rounds/ }).click();
    await expect(desk.getByRole("searchbox", { name: "Search rounds" })).toHaveValue("");
    await expect(desk.getByRole("listitem").first()).toBeVisible();
    const searchRounds = desk.getByRole("searchbox", { name: "Search rounds" });
    const approvedFilter = desk.getByRole("button", { name: "Approved", exact: true });
    await searchRounds.fill("Round");
    await approvedFilter.click();
    await page.locator(".skip-link").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#studio-main")).toBeFocused();
    await expect(searchRounds).toHaveValue("Round");
    await page.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: /^All rounds/ }).click();
    await expect(searchRounds).toHaveValue("");
    await page.goBack();
    await expect(searchRounds).toHaveValue("Round");
    await expect(approvedFilter).toHaveAttribute("aria-pressed", "true");
    const openedLink = desk.locator(".desk-round-title").last();
    const openedId = await openedLink.getAttribute("id");
    await openedLink.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".round-detail h1")).toBeFocused();
    await page.goBack();
    await expect(searchRounds).toHaveValue("Round");
    await expect(approvedFilter).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`[id="${openedId}"]`)).toBeFocused();
    await desk.getByRole("button", { name: "All rounds", exact: true }).click();
    await searchRounds.fill("");
    await page.screenshot({path:join(out,`rounds-${engine}.png`)});
    for(const width of [768,390,320]) {
      await page.setViewportSize({width,height:900});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:join(out,`rounds-${width}-${engine}.png`),fullPage:true});
    }
    const mobile = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await mobile.goto(base+"/?live=1");
    const mobileDesk = mobile.getByRole("region", { name: "Submitted rounds" });
    await expect(mobileDesk.getByRole("listitem").first()).toBeVisible();
    expect((await mobile.getByRole("button",{name:"New project",exact:true}).boundingBox()).height).toBeGreaterThanOrEqual(44);
    const projects = mobile.getByRole("navigation", { name: "Projects", includeHidden: true });
    const projectMenu = mobile.getByRole("button", { name: "Projects", exact: true });
    await expect(projects).toBeHidden();
    await projectMenu.tap();
    await expect(projects).toBeVisible();
    await projectMenu.tap();
    await expect(projects).toBeHidden();
    await mobileDesk.getByRole("link").first().click();
    await expect(mobile.locator(".round-comments")).toBeVisible();
    expect(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await mobile.screenshot({path:join(out,`detail-touch-${engine}.png`),fullPage:true});
    await mobile.close();
    step = "delete";
    await page.setViewportSize({width:1440,height:1000});
    await page.goto(reviewedUrl);
    await page.getByRole("button",{name:"Round actions",exact:true}).click();
    await page.getByRole("button",{name:"Delete round",exact:true}).click();
    await expect(page.getByRole("status").filter({ hasText: "Round deleted" })).toBeVisible();
    await expect(page.getByRole("button",{name:/^Deleted/})).toHaveCount(0);
    await expect(page.getByRole("button",{name:"Undo",exact:true})).toHaveCount(0);
    await expect(page.locator(".desk-round-list > li")).toHaveCount(before);
    await page.reload();
    await expect(page.getByRole("heading",{name:projectName,exact:true})).toBeVisible();
    await expect(repo.getByRole("link",{name:new RegExp(projectName)})).toHaveAttribute("aria-current","page");
    await expect(page.locator(".desk-round-list > li")).toHaveCount(before);
    await page.goto(reviewedUrl);
    await expect(page.getByRole("heading",{name:"Round not found",exact:true})).toBeVisible();
    await expect(page.getByText(comment,{exact:true})).toHaveCount(0);
    await page.screenshot({path:join(out,`deleted-${engine}.png`)});
    await page.getByRole("link",{name:"Back to rounds",exact:true}).click();
    await expect(page.getByRole("heading",{name:projectName,exact:true})).toBeVisible();
    step = "renumber active rounds";
    const auth = await page.request.post(base + "/api/auth/local", {
      headers: {Origin:base}, data:{persona:"reviewer"},
    });
    expect(auth.ok()).toBe(true);
    const {token} = await auth.json();
    async function post(path, data) {
      const response = await page.request.post(base + "/api" + path, {
        headers:{Origin:base,Authorization:`Bearer ${token}`}, data,
      });
      expect(response.ok()).toBe(true);
      return response.json();
    }
    async function submitDocked(preview, note, screenshot, signed = false, collided = false) {
      const widget = preview.getByRole("complementary", { name: "QA Studio" });
      const count = ctx.pages().length;
      const siteUrl = preview.url();
      ctx.on("page", countSubmitWindow);
      await widget.getByRole("button", { name: "Comment", exact: true }).click();
      await preview.locator("#intro-title").click({ position: { x: 20, y: 10 } });
      await widget.locator("#qa-comment").fill(note);
      await widget.getByRole("button", { name: "Save comment", exact: true }).click();
      if (collided) {
        await widget.getByRole("button", { name: "Submit QA", exact: true }).click();
        await expect(widget.getByRole("alert")).toBeVisible();
        await expect(widget.getByRole("button", { name: "Submit QA", exact: true })).toBeEnabled();
      }
      const [response] = await Promise.all([
        preview.waitForResponse(res => signed
          ? res.request().method() === "PUT" && new URL(res.url()).pathname.startsWith("/api/local-submissions/")
          : res.request().method() === "POST" && res.url() === base + "/api/batches"),
        widget.getByRole("button", { name: "Submit QA", exact: true }).click(),
      ]);
      expect(response.status()).toBe(201);
      const submittedId = response.request().postDataJSON().id;
      await expect(widget.getByRole("status")).toHaveText("Round submitted");
      await preview.screenshot({path: join(out, `${screenshot}-${engine}.png`)});
      await expect(widget.locator(".draft-list li")).toHaveCount(0);
      expect(preview.url()).toBe(siteUrl);
      expect(ctx.pages()).toHaveLength(count);
      expect(submitWindows).toBe(0);
      ctx.off("page", countSubmitWindow);
      const stored = await page.request.get(base + "/api/batches/" + submittedId, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(stored.ok()).toBe(true);
      expect(await stored.json()).toMatchObject({
        id: submittedId, author: { email: "reviewer@local.test" }, annotations: [{ comment: note }],
      });
      await post(`/batches/${submittedId}/delete`, {});
    }
    if (storageMode) {
      step = "submit again from the docked widget";
      const [duplicate] = await Promise.all([
        ctx.waitForEvent("page"), site.evaluate(() => { window.open(location.href, "_blank"); }),
      ]);
      await expect(duplicate.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
      await submitDocked(site, "Second round on the same Studio connection", "docked-submitted", true);
      await submitDocked(duplicate, "Feedback from a duplicated preview tab", "duplicated-tab-submitted", true, true);
      await duplicate.close();
      if (other) {
        step = "use an existing session on Studio's own origin";
        const same = await ctx.newPage();
        const samePanel = same.getByRole("complementary", { name: "QA Studio" });
        // Supply the signed-in local identity in place of Google's hosted browser session.
        await same.route(base + "/api/auth/google/session", route => route.fulfill({ json: { token } }));
        await same.goto(base + "/prototype/?qaProject=" + encodeURIComponent(projectId));
        const tabs = ctx.pages().length;
        ctx.on("page", countSubmitWindow);
        await samePanel.getByRole("button", { name: "Connect to QA Studio", exact: true }).click();
        await expect(samePanel.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
        await same.reload();
        await expect(samePanel.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
        expect(ctx.pages()).toHaveLength(tabs);
        expect(submitWindows).toBe(0);
        ctx.off("page", countSubmitWindow);
        await submitDocked(same, "Round from the signed-in Studio origin", "same-origin-submitted");
        await same.close();
      }
    }
    const numbered = await post("/projects", {name:"Round numbering " + engine,previewUrl:file.batch.annotations[0].capture.url});
    const submitNumbered = title => post("/batches", {
      ...file.batch, id:randomUUID(), projectId:numbered.id, title,
    });
    for (let i = 1; i <= 6; i++) {
      const old = await submitNumbered(`Deleted round ${i}`);
      await post(`/batches/${old.id}/delete`, {});
    }
    const numberedUrl = base + "/?project=" + numbered.id + "&live=1";
    const list = page.locator(".desk-round-list");
    const row = title => list.getByRole("listitem").filter({hasText:title});
    const openRound = title => row(title).locator(".desk-round-title");
    const labels = ".desk-round-title";
    const first = await submitNumbered("First surviving round");
    expect(first.round).toBe(7);
    await page.goto(numberedUrl);
    await expect(row(first.title).locator(labels)).toHaveText(/Round 1$/);
    const firstLink = await openRound(first.title).getAttribute("href");
    await openRound(first.title).click();
    await page.reload();
    await expect(page.locator(".round-state")).toContainText("Needs approval");
    await expect(page.locator(".studio-breadcrumb")).toContainText(/Round 1$/);

    const second = await submitNumbered("Middle round");
    const third = await submitNumbered("Latest surviving round");
    await page.goto(numberedUrl);
    await expect(list.locator(labels)).toHaveText([/Round 3$/,/Round 2$/,/Round 1$/]);
    await openRound(second.title).click();
    await page.getByRole("button",{name:"Round actions",exact:true}).click();
    await page.getByRole("button",{name:"Delete round",exact:true}).click();
    await expect(list.locator(labels)).toHaveText([/Round 2$/,/Round 1$/]);
    await expect(openRound(first.title)).toHaveAttribute("href",firstLink);
    const next = await submitNumbered("Next review");
    await page.goto(numberedUrl);
    await expect(row(next.title).locator(labels)).toHaveText(/Round 3$/);
    await expect(row(third.title).locator(labels)).toHaveText(/Round 2$/);
    await page.getByRole("searchbox",{name:"Search rounds"}).fill(next.title);
    await expect(list.locator(labels)).toHaveText([/Round 3$/]);
    await page.getByRole("searchbox",{name:"Search rounds"}).clear();
    await page.screenshot({path:join(out,`renumbered-${engine}.png`)});
    step = "Linear round routes";
    const issueSeed = Date.now();
    const key = "grow-" + issueSeed;
    const issue = `https://linear.app/example/issue/${key.toUpperCase()}/competitors`;
    const overrideKey = "grow-" + (issueSeed + 1);
    const override = `https://linear.app/example/issue/${overrideKey.toUpperCase()}/follow-up`;
    await post(`/projects/${numbered.id}`, {
      name: key.toUpperCase() + " " + numbered.name,
      previewUrl: numbered.previewUrl,
      repoName: "mt-www",
      linearIssue: issue,
    });
    await page.goto(numberedUrl);
    await expect(page.getByRole("heading",{name:numbered.name,exact:true})).toBeVisible();
    await expect(page.locator(".studio-heading").getByRole("link",{name:"Linear " + key.toUpperCase()})).toHaveAttribute("href", issue);
    await expect(list.getByRole("link",{name:"Linear " + key.toUpperCase()})).toHaveCount(0);
    await page.goto(base + `/mt-www/${key}?live=1`);
    await expect(list.getByRole("listitem")).toHaveCount(3);
    await expect(row(next.title).getByRole("link", { name: "Linear " + key.toUpperCase() })).toHaveAttribute("href", issue);
    const shortId = Buffer.from(next.id.replaceAll("-", ""), "hex").toString("base64url");
    const inheritedPath = `/mt-www/${key}/next-review-${shortId}?live=1`;
    await expect(openRound(next.title)).toHaveAttribute("href", inheritedPath);
    await openRound(next.title).click();
    await expect(page.locator(".round-state a")).toHaveAttribute("href", issue);
    await page.reload();
    await expect(page.getByRole("heading", { name: next.title, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Round actions", exact: true }).click();
    await page.getByRole("button", { name: "Change Linear issue", exact: true }).click();
    await page.getByLabel("Linear issue URL", { exact: true }).fill(override);
    await page.getByRole("button", { name: "Save Linear issue", exact: true }).click();
    await expect(page).toHaveURL(base + `/mt-www/${overrideKey}/next-review-${shortId}?live=1`);
    await expect(page.locator(".round-state a")).toHaveAttribute("href", override);
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: numbered.name, exact: true }).click();
    await expect(list.getByRole("listitem")).toHaveCount(3);
    await expect(row(next.title).getByRole("link", { name: "Linear " + overrideKey.toUpperCase() })).toHaveAttribute("href", override);
    await openRound(next.title).click();
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: overrideKey.toUpperCase(), exact: true }).click();
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await page.goBack();
    await expect(page.getByRole("heading", { name: next.title, exact: true })).toBeVisible();
    await page.goto(base + inheritedPath);
    await expect(page.locator(".round-state a")).toHaveAttribute("href", override);
    await page.getByRole("button", { name: "Round actions", exact: true }).click();
    await page.getByRole("button", { name: "Change Linear issue", exact: true }).click();
    await page.getByRole("button", { name: "Use project issue", exact: true }).click();
    await expect(page.locator(".round-state a")).toHaveAttribute("href", issue);
    await page.goto(base + `/?project=${numbered.id}&round=${next.id}&live=1`);
    await expect(page.getByRole("heading", { name: next.title, exact: true })).toBeVisible();
    expect(errors).toEqual([]);
    if (protectedMode || storageMode) expect(crossOriginApi).toEqual([]);
    results.push({engine,pass:true,projectId,submit:true,popup:true,approval:true,deletion:true,activeRoundNumbering:true,hiddenAfterReload:true,oldLinkUnavailable:true,submissionStatusClears:true,json:true,persistence:true,filters:true,responsive:true,crossOrigin:Boolean(other),protectedWindow:protectedMode,anonymousSubmit:Boolean(submitBase),authenticatedSubmit:Boolean(authSubmitBase),singleProject:storageMode,noStudioLinks:true,noSubmissionPopup:Boolean(submitBase || inlineSubmit),crossOriginApi,errors});
    console.log(`${engine}: central flow passed`);
  } catch(error) {
    for(const [i,p] of (ctx?.pages()||[]).entries())await p.screenshot({path:join(out,`failure-${engine}-${i}.png`)}).catch(()=>{});
    console.error(`Failed at ${step}`);throw error;
  } finally {await browser.close();}
}
await writeFile(join(out,"checks.json"),JSON.stringify(results,null,2));
console.log(JSON.stringify({out,results},null,2));
