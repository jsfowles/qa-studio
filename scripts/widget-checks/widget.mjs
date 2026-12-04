import { expect } from "@playwright/test";

// Geometry checks run at rest. The motion check uses a separate page.
export const desktopOptions = {
  viewport: { width: 1284, height: 1000 },
  reducedMotion: "reduce",
};

export const stubClipboard = () =>
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text) => {
        if (window.qaCopyFail) throw new Error("Clipboard blocked");
        window.qaCopy = text;
      },
    },
  });

export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=",
  "base64"
);

export const openDrafts = async (surface) => {
  const button = surface.getByRole("button", { name: /^Drafts/ });
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
};

export const idleFrames = (page) => page.evaluate(async () => {
  const frame = window.requestAnimationFrame;
  await new Promise((done) => frame(() => frame(done)));
  let count = 0;
  window.requestAnimationFrame = (callback) => {
    count++;
    return frame(callback);
  };
  try {
    window.dispatchEvent(new Event("scroll"));
    const node = document.createElement("span");
    document.body.append(node);
    node.remove();
    await Promise.resolve();
    return count;
  } finally {
    window.requestAnimationFrame = frame;
  }
});

export const widgetOn = (page) => {
  const panel = page.getByRole("complementary", { name: "QA Studio" });
  const rail = panel.getByRole("toolbar", { name: "QA Studio toolbar" });
  const drafts = panel.getByRole("region", { name: "Drafts", exact: true });
  const draftItems = panel.locator("#qa-drafts-panel ol > li");
  const more = panel.getByRole("group", { name: "More tools", exact: true });
  const moreButton = rail.getByRole("button", { name: "More tools", exact: true });
  const draftsButton = rail.getByRole("button", { name: /^Drafts/ });
  const commentButton = rail.getByRole("button", { name: "Comment", exact: true });
  const copy = drafts.getByRole("button", { name: "Copy JSON", exact: true });
  const copyExport = async () => {
    await openDrafts(panel);
    // A tag that names no project copies JSON and offers nothing to send.
    await expect(panel.getByRole("button", { name: "Submit QA", exact: true })).toHaveCount(0);
    await copy.click();
    await expect(drafts.getByRole("status")).toHaveText("JSON copied.");
    return page.evaluate(() => JSON.parse(window.qaCopy));
  };
  return { panel, rail, drafts, draftItems, more, moreButton, draftsButton, commentButton, copy, copyExport };
};
