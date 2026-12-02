import { toJpeg } from "html-to-image";
import {
  breakpointAt,
  type Capture,
  type Annotation,
  type Mark,
  type Point,
  type Project,
  type Rect,
} from "./model";

export const short = (value: string | null | undefined, max: number) =>
  (value || "").replace(/\s+/g, " ").trim().slice(0, max);
export const backdropSuffix = "::backdrop";
export const backdropBox = () => new DOMRect(0, 0, innerWidth, innerHeight);
export const selectorFor = (node: Element) => {
  const bits: string[] = [];
  for (let at: Element | null = node; at; at = at.parentElement) {
    if (
      at.id &&
      document.querySelectorAll(`#${CSS.escape(at.id)}`).length === 1
    ) {
      bits.unshift(`#${CSS.escape(at.id)}`);
      break;
    }
    const tag = at.localName;
    const peers: Element[] = at.parentElement
      ? Array.from(at.parentElement.children).filter(
          (peer) => peer.localName === tag
        )
      : [];
    bits.unshift(peers.length > 1 ? `${tag}:nth-of-type(${peers.indexOf(at) + 1})` : tag);
  }
  return bits.join(" > ");
};
const privateContent = [
  "input", "textarea", "select", "[contenteditable]",
  "[role~='textbox']", "[role~='searchbox']", "[role~='combobox']", "[role~='spinbutton']",
  "iframe", "object", "embed", "svg:has(foreignObject, use)",
].join(", ");

export function capturePageUrl() {
  const url = new URL(location.href);
  url.search = "";
  url.hash = "";
  url.username = "";
  url.password = "";
  return url.href;
}

const nodeText = (node: Element) => {
  if (node.closest(privateContent) || node.querySelector(privateContent)) return "";
  if (node instanceof HTMLImageElement) {
    let name = "";
    try {
      name = decodeURIComponent(
        new URL(node.currentSrc || node.src, location.href).pathname
          .split("/")
          .pop() || ""
      );
    } catch {
      /* Missing image URLs are valid. */
    }
    return `Image ${name || "(unnamed)"}. Alt: ${
      node.getAttribute("alt") ?? "(not set)"
    }`;
  }
  return (
    (node instanceof HTMLElement && node.innerText) ||
    node.getAttribute("aria-label") ||
    ""
  );
};
export const captureTarget = (node: Element, project: Project, point?: Point, backdrop = false): Capture => {
  const rect = backdrop ? backdropBox() : node.getBoundingClientRect();
  const label = node.id ? `${node.localName}#${node.id}` : node.localName;
  const text = backdrop ? "Modal backdrop" : nodeText(node);
  const selector = selectorFor(node);
  return {
    url: capturePageUrl().slice(0, 4000),
    path: location.pathname.slice(0, 2000),
    selector: backdrop ? selector.slice(0, 8000 - backdropSuffix.length) + backdropSuffix : selector.slice(0, 8000),
    element: backdrop ? short(label + backdropSuffix, 400) : short(text ? `${label}: ${text}` : label, 400),
    text: short(text, 2000),
    classes: (node.getAttribute("class") || "").slice(0, 4000),
    rect: {
      x: rect.left + scrollX,
      y: rect.top + scrollY,
      width: rect.width,
      height: rect.height,
    },
    point: point ?? {
      x: rect.left + scrollX + rect.width / 2,
      y: rect.top + scrollY + rect.height / 2,
    },
    viewport: {
      width: innerWidth,
      height: innerHeight,
      scrollX,
      scrollY,
    },
    breakpoint: { ...breakpointAt(project, innerWidth) },
  };
};
export function resolve(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}
export function visible(node: Element | null): node is Element {
  if (!node?.isConnected || !node.getClientRects().length) return false;
  const rect = node.getBoundingClientRect(),
    style = getComputedStyle(node);
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    style.opacity !== "0"
  );
}
export const targetBox = (selector: string) => {
  if (selector.endsWith(backdropSuffix)) {
    const dialog = resolve(selector.slice(0, -backdropSuffix.length));
    return dialog?.matches("dialog:modal") ? backdropBox() : null;
  }
  const node = resolve(selector);
  return visible(node) ? node.getBoundingClientRect() : null;
};
export async function imageFile(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
    throw new Error("Choose a PNG, JPEG, or WebP image.");
  if (file.size > 15000000)
    throw new Error("Choose an image smaller than 15 MB.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(
      1,
      1200 / image.naturalWidth,
      900 / image.naturalHeight
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx)
      throw new Error("Image processing is unavailable in this browser.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.82);
    if (data.length > 1900000)
      throw new Error("This image is too large. Choose a smaller image.");
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function snapshotImage(node: Element) {
  if (!(node instanceof HTMLElement))
    throw new Error(
      "Image capture needs an HTML element."
    );
  if (node.closest(privateContent)) {
    throw new Error("Choose the surrounding element to capture an image without form fields.");
  }
  const box = node.getBoundingClientRect();
  if (box.width < 1 || box.height < 1 || box.width * box.height > 4000000)
    throw new Error(
      "This element is too large or hidden. Choose a smaller element for an image."
    );
  const ratio = Math.min(1, 1200 / box.width, 900 / box.height);
  // JPEG has no alpha channel. Composite ancestor solid colors onto the page's
  // default white canvas so transparent text does not acquire a black matte.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  let backgroundColor = "#fff";
  if (context) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 1, 1);
    const backgrounds: string[] = [];
    for (
      let parent = node.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      backgrounds.push(getComputedStyle(parent).backgroundColor);
    }
    for (const color of backgrounds.reverse()) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    backgroundColor = `rgb(${red}, ${green}, ${blue})`;
  }
  const image = await toJpeg(node, {
    backgroundColor,
    style: { backgroundColor: getComputedStyle(node).backgroundColor },
    quality: 0.82,
    pixelRatio: ratio,
    width: box.width,
    height: box.height,
    skipFonts: true,
    filter: (at) => !(at instanceof Element) ||
      !at.matches(`#qa-studio-root, ${privateContent}, script, style`),
  });
  if (image.length > 1900000)
    throw new Error(
      "The image is too large to attach."
    );
  return image;
}

type MarkTarget = {
  capture: Pick<Capture, "selector" | "rect"> & { viewport: Pick<Capture["viewport"], "width"> };
};

function markAnchors(mark: Mark, item: MarkTarget) {
  return mark.anchors ||
    (!mark.frame || mark.frame.width === item.capture.viewport.width
      ? [{ selector: item.capture.selector, rect: item.capture.rect }]
      : []);
}

export function pinPosition(
  capture: Pick<Capture, "rect" | "point">,
  box: Pick<DOMRect, "left" | "top" | "width" | "height">,
  viewport: Pick<Rect, "width" | "height">,
) {
  const { point, rect } = capture;
  const x = box.left + box.width * Math.max(0, Math.min(1, (point.x - rect.x) / (rect.width || 1)));
  const y = box.top + box.height * Math.max(0, Math.min(1, (point.y - rect.y) / (rect.height || 1)));
  if (x < 0 || x > viewport.width || y < 0 || y > viewport.height) return null;

  const size = 28;
  return {
    left: Math.max(0, Math.min(viewport.width - size, x - size / 2)),
    top: Math.max(0, Math.min(viewport.height - size, y - size / 2)),
  };
}

function mapPoint(point: Point, from: Rect, to: Rect): Point {
  return {
    x: to.x + (point.x - from.x) * (to.width / (from.width || 1)),
    y: to.y + (point.y - from.y) * (to.height / (from.height || 1)),
  };
}

export function placeCapturedMark(mark: Mark, item: Annotation): Mark {
  const rect = item.imageFrame?.rect ?? item.capture.rect;
  const anchors = markAnchors(mark, item);
  return {
    ...mark,
    points: mark.points.map((point, index) => {
      const anchor = anchors[Math.min(index, anchors.length - 1)];
      return anchor?.selector === item.capture.selector
        ? mapPoint(point, anchor.rect, rect)
        : point;
    }),
  };
}

export function placeMark(mark: Mark, item: MarkTarget): Mark | null {
  const anchors = markAnchors(mark, item);
  if (!anchors.length) return mark;
  const live = anchors.map((anchor) => {
    const box = targetBox(anchor.selector);
    if (!box) return null;
    return {
      saved: anchor.rect,
      box: {
        x: box.x + scrollX,
        y: box.y + scrollY,
        width: box.width,
        height: box.height,
      },
    };
  });
  if (live.some((a) => !a)) return null;
  return {
    ...mark,
    points: mark.points.map((p, i) => {
      const { saved, box } = live[Math.min(i, live.length - 1)]!;
      return mapPoint(p, saved, box);
    }),
  };
}

export const captureLabel = (item: Annotation) => {
  const tag = item.capture.element.split(/[\s:#.]/, 1)[0];
  if (["main", "body", "html"].includes(tag)) return "Page";
  return short(item.capture.text || item.capture.element, 42);
};
