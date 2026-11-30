import { expect, it } from "vitest";
import { DraftStore } from "../src/widget/drafts";
import { defaultBreakpoints, type Annotation, type Project } from "../src/widget/model";
import { preview, widgetExport } from "./support/export";
import { memoryStorage } from "./support/storage";

const pricing = `${preview}/pricing/`;
const comment = (text: string, path = "/pricing/"): Annotation => {
  const [item] = widgetExport({ comments: [text] }).batch.annotations;
  return { ...item, capture: { ...item.capture, url: `${preview}${path}`, path } };
};
const tab = (storage: Storage | null, page = pricing) => new DraftStore({ storage, origin: preview, page, projectId: "mangomint/mt-www" });
const keep = () => {};
const project: Project = { id: "mangomint/mt-www", name: "mt-www", previewUrl: `${preview}/`, origins: [preview], breakpoints: defaultBreakpoints };
const texts = (items: Annotation[]) => items.map((item) => item.comment);

it("keeps drafts for the next visit to the page", () => {
  const storage = memoryStorage();
  const first = tab(storage);
  first.load();
  first.save([comment("Tighten this heading.")], keep);

  expect(texts(tab(storage).load()!)).toEqual(["Tighten this heading."]);
});

it("keeps both comments when two tabs each add one", () => {
  const storage = memoryStorage();
  const left = tab(storage);
  const right = tab(storage);
  left.load();
  right.load();

  left.save([comment("From the left tab.")], keep);
  let merged: Annotation[] = [];
  right.save([comment("From the right tab.")], (saved) => (merged = saved));

  expect(texts(merged).sort()).toEqual(["From the left tab.", "From the right tab."]);
  expect(texts(tab(storage).load()!).sort()).toEqual(["From the left tab.", "From the right tab."]);
});

it("refuses to overwrite a comment that another tab changed", () => {
  const storage = memoryStorage();
  const original = comment("Original wording.");
  const left = tab(storage);
  left.load();
  left.save([original], keep);
  const right = tab(storage);
  right.load();

  left.save([{ ...original, comment: "Edited on the left." }], keep);

  expect(() => right.save([{ ...original, comment: "Edited on the right." }], keep)).toThrow("changed in another tab");
  expect(texts(tab(storage).load()!)).toEqual(["Edited on the left."]);
});

it("picks up another tab's change only while this tab has nothing unsaved", () => {
  const storage = memoryStorage();
  const left = tab(storage);
  const right = tab(storage);
  left.load();
  const seen = right.load()!;
  left.save([comment("Added elsewhere.")], keep);
  const changedKey = storage.key(0)!;

  expect(right.sync(changedKey, [comment("Typed but not saved.")])).toBeUndefined();
  expect(texts(right.sync(changedKey, seen)!)).toEqual(["Added elsewhere."]);
});

it("keeps each page's drafts apart, under the key earlier versions used", () => {
  const storage = memoryStorage();
  const saved = tab(storage, pricing);
  saved.load();
  saved.save([comment("On the pricing page.")], keep);

  expect(storage.key(0)).toBe(
    "qa-studio:file:v1:https%3A%2F%2Fdeploy-preview-1544--mangomint-www.netlify.app:mangomint%2Fmt-www::unknown:https://deploy-preview-1544--mangomint-www.netlify.app/pricing/",
  );
  expect(tab(storage, `${preview}/about/`).load()).toEqual([]);
});

it("brings drafts saved under a query string onto the page they belong to", () => {
  const storage = memoryStorage();
  const older = tab(storage, `${pricing}?plan=pro`);
  older.load();
  older.save([comment("Saved with a query string.")], keep);
  const here = tab(storage);
  const found = here.load()!;
  expect(texts(found)).toEqual(["Saved with a query string."]);
  here.save([...found, comment("Saved on the page.")], keep);

  expect(texts(tab(storage).load()!).sort()).toEqual(["Saved on the page.", "Saved with a query string."]);
  expect(storage.length).toBe(1);
});

it("knows when a comment exists only in this tab", () => {
  const storage = memoryStorage();
  const here = tab(storage);
  here.load();
  let current: Annotation[] = [];
  here.save([comment("On disk.")], (saved) => (current = saved));
  expect(here.isPersisted(current)).toBe(true);

  storage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  expect(() => here.save([...current, comment("Did not fit.")], (saved) => (current = saved))).toThrow("storage is full");
  expect(texts(current)).toEqual(["On disk.", "Did not fit."]);
  expect(here.isPersisted(current)).toBe(false);
  expect(tab(null).isPersisted([])).toBe(false);
});

it("sends every draft on the preview as one round, then forgets them", () => {
  const storage = memoryStorage();
  const about = tab(storage, `${preview}/about/`);
  about.load();
  about.save([comment("On the about page.", "/about/")], keep);
  const here = tab(storage);
  let current = here.load()!;
  here.save([comment("On the pricing page.")], (saved) => (current = saved));

  const round = here.exportJson(project, current, keep);
  expect(texts(round.annotations).sort()).toEqual(["On the about page.", "On the pricing page."]);
  expect(JSON.parse(round.text).prompt).toContain("On the about page.");

  expect(here.finishRound(current, round.annotations)).toEqual([]);
  expect(tab(storage).load()).toEqual([]);
  expect(tab(storage, `${preview}/about/`).load()).toEqual([]);
});

it("lists drafts that cannot be sent, and says why when sending", () => {
  const storage = memoryStorage();
  const here = tab(storage);
  here.load();
  const foreign = { ...comment("Saved on another site."), capture: { ...comment("x").capture, url: "https://example.com/pricing/" } };
  let current: Annotation[] = [];
  here.save([comment("Fine to send."), foreign], (saved) => (current = saved));

  expect(texts(here.collect(current, keep, false))).toEqual(["Fine to send."]);
  expect(() => here.exportJson(project, current, keep)).toThrow("belongs to another website");
});

it("drops markup from retired tools and keeps the comment", () => {
  const storage = memoryStorage();
  const here = tab(storage);
  here.load();
  const arrow = { id: crypto.randomUUID(), kind: "arrow", color: "red", points: [{ x: 0, y: 0 }, { x: 40, y: 40 }] };
  here.save([comment("Has old markup.")], keep);
  const key = storage.key(0)!;
  const stored = JSON.parse(storage.getItem(key)!);
  stored.drafts[0].marks = [arrow, { ...arrow, id: crypto.randomUUID(), kind: "measure" }, { ...arrow, id: crypto.randomUUID(), kind: "circle" }];
  storage.setItem(key, JSON.stringify(stored));

  const [loaded] = tab(storage).load()!;
  expect(loaded.comment).toBe("Has old markup.");
  expect(loaded.marks.map((mark) => mark.kind)).toEqual(["arrow"]);
});

it("works in the tab alone when the browser refuses storage", () => {
  const here = tab(null);
  expect(here.load()).toBeNull();
  let current: Annotation[] = [];
  here.save([comment("Only in this tab.")], (saved) => (current = saved));
  expect(texts(here.collect(current, keep))).toEqual(["Only in this tab."]);
});
