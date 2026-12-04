import { expect } from "@playwright/test";
import { openDrafts } from "./widget.mjs";

export const checkViewer = async (preview, copied, { bundles, pageSelectedHtml, studio }) => {
  const previewUrl = preview.url();
  const savedRound = "a".repeat(64);
  const note = { ...copied.batch.annotations[0], done: false, drawing: false, image: false };
  const mobileNote = {
    ...note,
    id: "00000000-0000-4000-8000-000000000002",
    comment: "Check the phone layout.",
    targets: { breakpoints: ["mobile"] },
    capture: {
      ...note.capture,
      breakpoint: copied.project.breakpoints.find(bp => bp.id === "mobile"),
      viewport: { ...note.capture.viewport, width: 390 },
    },
  };
  await preview.evaluate(round => {
    sessionStorage.setItem("qa-studio:round:" + location.origin + ":" + round, JSON.stringify({
      token: "viewer-grant", expires: Math.floor(Date.now() / 1000) + 3600,
    }));
  }, savedRound);
  await preview.route("**/api/round-view/" + savedRound, route => {
    if (route.request().headers().authorization !== "Bearer viewer-grant") return route.fulfill({ status: 403 });
    return route.fulfill({ json: {
      number: 1, dashboard: "/dashboard", breakpoints: copied.project.breakpoints,
      notes: [note, mobileNote],
    } });
  });
  const requestedBundles = [];
  const frameRequests = [];
  preview.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (!bundles.has(path) && !path.startsWith("/api/round-view/")) return;
    if (request.frame() !== preview.mainFrame()) frameRequests.push(path);
    else if (bundles.has(path)) requestedBundles.push(path);
  });
  const checkFrame = async (expectedBundles) => {
    await preview.getByRole("button", { name: /Check the phone layout/ }).click();
    const frame = preview.frameLocator('iframe[title="Responsive QA preview"]');
    const pin = frame.getByRole("button", { name: /^Comment 2,/ });
    await expect(pin).toBeVisible();
    expect(await pin.evaluate(() => innerWidth)).toBe(390);
    await preview.getByRole("button", { name: "Hide round notes" }).click();
    await pin.click();
    await expect(preview.getByLabel("Comment 2 details")).toContainText(mobileNote.comment);
    expect(frameRequests.splice(0)).toEqual(expectedBundles);
  };
  const savedUrl = previewUrl + "?qa-round=" + savedRound;
  await preview.goto(savedUrl);
  await expect(preview.getByRole("heading", { name: /Round 1/ })).toBeVisible();
  await expect(preview.getByRole("list", { name: "Round order" })).toContainText("Sent after signing in.");
  expect(requestedBundles.splice(0)).toEqual(["/qa-studio.js", "/qa-round.js"]);
  await checkFrame(["/qa-studio.js", "/qa-round.js"]);

  await preview.route(previewUrl + "**", route => route.fulfill({ contentType: "text/html", body: pageSelectedHtml }));
  const handoffKey = "qa-studio:round:" + new URL(previewUrl).origin + ":" + savedRound;
  await preview.evaluate(key => sessionStorage.removeItem(key), handoffKey);
  let exchange;
  const launch = "l".repeat(43);
  let challenge;
  let receivedLaunch;
  studio.openRound = (params) => {
    receivedLaunch = params.get("qa-round-launch");
    challenge = params.get("challenge");
    return savedUrl + "#qa-round-code=fixture-code";
  };
  await preview.route("**/api/round-view/" + savedRound, route => {
    if (route.request().method() !== "POST") return route.fallback();
    exchange = route.request().postDataJSON();
    return route.fulfill({ json: { token: "viewer-grant", expires: Math.floor(Date.now() / 1000) + 3600 } });
  });
  const noteId = note.id;
  const noteUrl = savedUrl + "&qa-note=" + noteId;
  await preview.goto(noteUrl);
  await expect(preview.getByRole("link", { name: "Open this round in QA Studio" })).toBeVisible();
  expect(challenge).toBeUndefined();
  expect(requestedBundles.splice(0)).toEqual(["/qa-round.js"]);
  await preview.goto(noteUrl + "&qa-round-launch=" + launch);
  await expect(preview.locator(`button[data-note="${noteId}"]`)).toHaveAttribute("aria-pressed", "true");
  studio.openRound = null;
  expect(preview.url()).toBe(noteUrl);
  expect(receivedLaunch).toBe(launch);
  expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(exchange).toEqual({ code: "fixture-code", verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
  expect(requestedBundles.splice(0)).toEqual(["/qa-round.js", "/qa-studio.js", "/qa-round.js", "/qa-round.js"]);
  await checkFrame(["/qa-round.js"]);

  const authorButton = preview.getByRole("button", { name: "Comment", exact: true });
  for (const destination of [previewUrl, previewUrl + "?qa-round=invalid"]) {
    await preview.goto(destination);
    await expect(authorButton).toBeEnabled();
    expect(requestedBundles.splice(0)).toEqual(["/qa-studio.js"]);
  }
  await preview.route("**/qa-round.js", route => route.abort());
  await preview.goto(savedUrl);
  await authorButton.click();
  await preview.locator("#first").click({ position: { x: 100, y: 90 } });
  await preview.locator("#qa-comment").fill("Viewer fallback works");
  await preview.getByRole("button", { name: "Save comment", exact: true }).click();
  const fallback = preview.getByRole("complementary", { name: "Embed test" });
  await openDrafts(fallback);
  await fallback.getByRole("button", { name: "Copy JSON", exact: true }).click();
  expect(await preview.evaluate(() => JSON.parse(window.qaCopy).project)).toMatchObject({
    id: "mangomint/mt-www", branch: "feature/embed",
  });
  expect(requestedBundles.splice(0)).toEqual(["/qa-round.js", "/qa-studio.js"]);
  await preview.route(previewUrl + "**", route => route.fulfill({
    contentType: "text/html", body: pageSelectedHtml.replace('data-project="mangomint/mt-www"', ""),
  }));
  await preview.reload();
  await expect(authorButton).toBeEnabled();
  expect(requestedBundles).toEqual(["/qa-studio.js"]);
};
