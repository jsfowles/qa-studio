import { expect } from "@playwright/test";
import { join } from "node:path";

export const checkMobile = async (browser, { url, out, engine }) => {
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
};

export const checkMotion = async (browser, url, errors) => {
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
};
