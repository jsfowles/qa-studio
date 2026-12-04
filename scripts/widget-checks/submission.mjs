import { expect } from "@playwright/test";
import { openDrafts, stubClipboard } from "./widget.mjs";

export const checkSubmission = async (preview, url, studio) => {
  studio.icons.length = 0;
  studio.access = 401;
  await preview.addInitScript(stubClipboard);
  await preview.addInitScript(() => { URL.parse = undefined; });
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
  await preview.goto(previewUrl + "?preview-secret=fixture#private-fragment");
  await expect(signedOut.getByRole("link", { name: "Open branch preview" }))
    .toHaveAttribute("href", "https://deploy-preview-1544--mangomint-www.netlify.app/project/");
  await expect(signedOut.getByRole("button", { name: "Comment", exact: true })).toBeDisabled();
  await openDrafts(signedOut);
  await expect(submit).toBeDisabled();
  await expect(signedOut.getByRole("button", { name: "Copy JSON", exact: true })).toBeEnabled();
  expect(studio.rounds).toHaveLength(0);

  studio.access = 503;
  await preview.goto(previewUrl);
  const retry = signedOut.getByRole("button", { name: "Retry connection check" });
  await expect(retry).toBeVisible();
  studio.access = 401;
  await retry.click();
  await expect(signedOut.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
  await openDrafts(signedOut);
  await submit.click();
  await preview.waitForURL(/\/widget\/sign-in\?/);
  const signIn = new URL(preview.url()).searchParams;
  expect(signIn.get("project")).toBe("mangomint/mt-www");
  expect(signIn.get("target")).toBe(previewUrl);
  expect(signIn.get("challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);

  // QA Studio stalls on the icon. The round's receipt shouldn't wait for it.
  let release;
  studio.iconHold = new Promise((done) => { release = done; });
  await preview.goto(previewUrl + "#qaStudioCode=" + "c".repeat(43));
  const back = preview.getByRole("complementary", { name: "QA Studio" });
  await expect(back.locator("#qa-round-receipt")).toContainText("1 comment sent to QA Studio.");
  expect(preview.url()).toBe(previewUrl);
  expect(studio.rounds).toHaveLength(1);
  expect(studio.rounds[0].authorization).toBe("Bearer test-grant");
  // The page's SVG icon ranks above its 32px PNG link, and arrives drawn as a 64px PNG.
  expect(studio.icons).toHaveLength(1);
  expect(studio.icons[0]).toMatchObject({ authorization: "Bearer test-grant", type: "image/png", source: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
  expect(studio.icons[0].bytes.subarray(1, 4).toString()).toBe("PNG");
  expect(studio.icons[0].bytes.readUInt32BE(16)).toBe(64);
  release();
  studio.iconHold = null;
  expect(studio.rounds[0].export).not.toHaveProperty("prompt");
  expect(studio.rounds[0].export.project).toMatchObject({ branch: "jakef/grow-130-cards", deploy: "6b08ee1f4b5ae7454f730a58", commit: "975ab34c7" });
  expect(studio.rounds[0].export.batch.annotations.map((item) => item.comment)).toEqual(["Sent after signing in."]);
  expect(await preview.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("qa-studio:file:")).map((key) => JSON.parse(localStorage.getItem(key)).drafts.length))).toEqual([0]);
  return copied;
};
