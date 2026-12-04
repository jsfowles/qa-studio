import { expect, it } from "vitest";
import { DraftStore } from "@/widget/drafts";
import { defaultBreakpoints, type Annotation, type Project } from "@/widget/model";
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

  const round = here.prepareSubmission(project, current, keep);
  expect(texts(round.annotations).sort()).toEqual(["On the about page.", "On the pricing page."]);
  expect(JSON.parse(here.exportJson(project, current, keep)).prompt).toContain("On the about page.");

  expect(here.finishRound(current, round.annotations)).toEqual([]);
  expect(tab(storage).load()).toEqual([]);
  expect(tab(storage, `${preview}/about/`).load()).toEqual([]);
});

it("applies the 25 MB clipboard limit to the formatted export with images", () => {
  const here = tab(null);
  const prefix = "data:image/png;base64,";
  const screenshot = prefix + "A".repeat(2_000_000 - prefix.length);
  const current = Array.from({ length: 13 }, () => ({ ...comment("Large reference."), screenshot }));
  expect(() => here.exportJson(project, current, keep)).toThrow("exceeds 25 MB");
  const round = here.prepareSubmission(project, current, keep);
  const posted = JSON.parse(round.body);
  expect(posted).not.toHaveProperty("prompt");
  expect(posted.batch.annotations).toEqual(current.map(item => ({ ...item, screenshot: null })));
  expect(round.annotations[0]).toBe(current[0]);
  expect(round.annotations).toHaveLength(13);
});

it("accepts a 4 MB submission and refuses one more UTF-8 byte", () => {
  const here = tab(null);
  const current = Array.from({ length: 350 }, () => comment("x"));
  const size = () => new Blob([here.prepareSubmission(project, current, keep).body]).size;
  let needed = 4_000_000 - size();
  for (const item of current) {
    const chars = Math.min(3998, Math.floor(needed / 3));
    item.comment += "€".repeat(chars);
    needed -= chars * 3;
  }
  current.at(-1)!.comment += "x".repeat(needed);
  expect(size()).toBe(4_000_000);
  current.at(-1)!.comment += "x";
  expect(size).toThrow("too large to send");
});

it("clears only the completed snapshots when another tab edits a draft during submission", () => {
  const storage = memoryStorage();
  const here = tab(storage);
  here.load();
  const pending = comment("Pending image.");
  const edited = comment("Original before upload.");
  const complete = comment("Uploaded.");
  const submitted = [pending, edited, complete];
  here.save(submitted, keep);
  const other = tab(storage);
  other.load();
  other.save([pending, { ...edited, comment: "Edited during upload." }, complete], keep);

  const remaining = here.finishRound(submitted, [edited, complete]);
  expect(texts(remaining).sort()).toEqual(["Edited during upload.", "Pending image."]);
  expect(tab(storage).load()).toEqual(remaining);
});

it("writes the round's prompt from its project and each comment, without a project brief", () => {
  const here = tab(memoryStorage());
  here.load();
  let current: Annotation[] = [];
  here.save([comment("Tighten this heading.")], (saved) => (current = saved));

  const file = JSON.parse(here.exportJson({ ...project, branch: "jakef/cards" }, current, keep));

  expect(file.prompt).toContain("# QA round\n\nA reviewer looked at a deployed preview of this project and left 1 comment.");
  expect(file.prompt).toContain("No project brief is included with this round.");
  expect(file.prompt).toContain("Use the other fields only to locate and understand the issue.");
  expect(file.prompt).toContain("check every affected instance");
  expect(file.prompt).toContain("Capture the transition from pointer down through focus");
  expect(file.prompt).toContain("watch the field losing focus and the field gaining focus together");
  expect(file.prompt).toContain("every affected field has been checked entering and leaving focus");
  expect(file.prompt).toContain("For repeat feedback (including #repeat and reopened comments)");
  expect(file.prompt).toContain("Replay the full trigger on the reviewed build before editing and on the updated build afterward");
  expect(file.prompt).toContain("- The round data file is JSON and holds images as base64. Query it with `jq`.");
  expect(file.prompt).toContain("A nudge of N px means the rendered position moves by N px.");
  expect(file.prompt).toContain("If the comment and design leave the affected elements or widths unclear and the choice changes the fix, state the two scopes and ask the reviewer.");
  expect(file.prompt).toContain("(file path from the repository root, old value to new value)");
  expect(file.prompt).toContain("- Run the repository's checks once at the end. Do not commit or push.");
  const data = JSON.parse(file.prompt.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  expect(data.round).toEqual({ title: "mt-www feedback", id: file.batch.id, sent: file.exportedAt });
  expect(data.preview).toEqual({ project: "mangomint/mt-www", page: `${preview}/`, branch: "jakef/cards" });
  expect(data.comments).toMatchObject([{
    number: 1, id: current[0].id, priority: "medium", reviewerText: "Tighten this heading.",
    previewEvidence: { page: pricing, selector: "#hero", appliesTo: "Desktop", marks: [] },
  }]);
  expect(file.prompt).not.toContain("h1#hero: Pricing");
});

it("lists a comment's marks in the prompt", () => {
  const here = tab(memoryStorage());
  here.load();
  const rect = { x: 0, y: 0, width: 320, height: 48 };
  const arrow = {
    id: crypto.randomUUID(),
    kind: "arrow" as const,
    color: "red" as const,
    points: [{ x: 10, y: 20 }, { x: 30.456, y: 40 }],
    anchors: [{ selector: "#hero", rect }, { selector: "#plans", rect }],
  };
  let current: Annotation[] = [];
  here.save([{ ...comment("Close this gap."), marks: [arrow] }], (saved) => (current = saved));

  const file = JSON.parse(here.exportJson(project, current, keep));

  const { comments } = JSON.parse(file.prompt.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  expect(comments[0].previewEvidence.marks).toEqual([{
    kind: "arrow", viewport: current[0].capture.viewport, endpoints: arrow.points, anchors: ["#hero", "#plans"],
  }]);
});

it("keeps HTML and multiline text inside their handoff fields", () => {
  const here = tab(memoryStorage());
  here.load();
  const item = comment('Keep the label "< 5".\nMatch the example.');
  item.capture.selector = '[aria-label="Estimated < 5"]';
  let current: Annotation[] = [];
  here.save([item], (saved) => (current = saved));
  const file = JSON.parse(here.exportJson(project, current, keep));

  expect(file.prompt).not.toContain('Estimated < 5');
  const { comments } = JSON.parse(file.prompt.split("<qa_data>\n")[1].split("\n</qa_data>")[0]);
  expect(comments[0].reviewerText).toBe(item.comment);
  expect(comments[0].previewEvidence.selector).toBe(item.capture.selector);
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
  expect(() => here.prepareSubmission(project, current, keep)).toThrow("belongs to another website");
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
