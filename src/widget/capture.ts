import { toJpeg } from "html-to-image";
import {
  breakpointAt,
  type Capture,
  type Annotation,
  type Mark,
  type Point,
  type Project,
  type Rect,
} from "../shared/model";

// Layout spacing belongs to the heading, not a full-text inline paint wrapper.
// Partial text, links, semantic/focusable spans, and non-inline boxes stay exact.
export function gapTarget(node: Element, exact = false): Element {
  if (exact || node.localName !== "span") return node;
  const heading = node.closest("h1,h2,h3,h4,h5,h6");
  const text = (el:Element) => el.textContent?.replace(/\s+/g," ").trim();
  if (!heading || !text(node) || text(node) !== text(heading)) return node;
  for (let el:Element|null=node; el && el!==heading; el=el.parentElement) {
    if (el.localName !== "span" || getComputedStyle(el).display !== "inline" ||
      el.matches("[tabindex],[contenteditable],[aria-label],[aria-labelledby]") ||
      (el.hasAttribute("role") && !["presentation","none"].includes(el.getAttribute("role")!))) return node;
  }
  if (node.querySelector("a,button,input,select,textarea,img,svg,[tabindex],[contenteditable]")) return node;
  return heading;
}

const props = [
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-transform",
  "text-decoration",
  "white-space",
  "word-break",
  "overflow-wrap",
  "color",
  "background-color",
  "background-image",
  "background-size",
  "background-position",
  "background-repeat",
  "opacity",
  "box-shadow",
  "filter",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-radius",
  "outline",
  "box-sizing",
  "width",
  "height",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
  "padding",
  "margin",
  "overflow-x",
  "overflow-y",
  "display",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "row-gap",
  "column-gap",
  "flex-direction",
  "flex-wrap",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "justify-content",
  "align-items",
  "align-self",
  "grid-template-columns",
  "grid-template-rows",
  "grid-column",
  "grid-row",
  "transform",
  "transform-origin",
];
const parentProps = [
  "display",
  "position",
  "width",
  "height",
  "padding",
  "margin",
  "row-gap",
  "column-gap",
  "flex-direction",
  "justify-content",
  "align-items",
  "grid-template-columns",
  "grid-template-rows",
  "background-color",
  "background-image",
  "transform",
];
const pseudoProps = [
  "display",
  "position",
  "width",
  "height",
  "background-color",
  "background-image",
  "background-size",
  "background-position",
  "border",
  "opacity",
  "box-shadow",
  "transform",
];
export const short = (value: string | null | undefined, max = 160) =>
  (value || "").replace(/\s+/g, " ").trim().slice(0, max);
export function selectorFor(node: Element, full = false) {
  const bits: string[] = [];
  for (let at: Element | null = node; at; at = at.parentElement) {
    if (
      !full &&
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
    bits.unshift(
      `${tag}${full && at.id ? `#${CSS.escape(at.id)}` : ""}${
        full
          ? Array.from(at.classList)
              .map((name) => `.${CSS.escape(name)}`)
              .join("")
          : ""
      }${peers.length > 1 ? `:nth-of-type(${peers.indexOf(at) + 1})` : ""}`
    );
  }
  return bits.join(" > ");
}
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

export function nodeText(node: Element) {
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
}
export function describe(node: Element) {
  const label = node.id ? `${node.localName}#${node.id}` : node.localName;
  const text = nodeText(node);
  return short(text ? `${label}: ${text}` : label, 400);
}
function readCss(node: Element, names: string[], pseudo?: string) {
  const style = getComputedStyle(node, pseudo);
  return Object.fromEntries(
    names.map((name) => [
      name,
      style.getPropertyValue(name).trim()
        .replace(/url\((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)]*)\)/gi, 'url("[redacted]")')
        .slice(0, 1500),
    ])
  );
}
export function captureTarget(
  node: Element,
  project: Project,
  point?: Point
): Capture {
  const rect = node.getBoundingClientRect();
  const at = point || {
    x: rect.left + rect.width / 2 + scrollX,
    y: rect.top + rect.height / 2 + scrollY,
  };
  const parent = node.parentElement;
  return {
    url: capturePageUrl().slice(0, 4000),
    path: location.pathname.slice(0, 2000),
    title: document.title.slice(0, 400),
    selector: selectorFor(node).slice(0, 8000),
    fullPath: selectorFor(node, true).slice(0, 16000),
    element: describe(node),
    text: short(nodeText(node), 2000),
    classes: (node.getAttribute("class") || "").slice(0, 4000),
    rect: {
      x: rect.left + scrollX,
      y: rect.top + scrollY,
      width: rect.width,
      height: rect.height,
    },
    point: at,
    viewport: {
      width: innerWidth,
      height: innerHeight,
      dpr: devicePixelRatio,
      scrollX,
      scrollY,
      userAgent: navigator.userAgent.slice(0, 1000),
    },
    breakpoint: { ...breakpointAt(project, innerWidth) },
    styles: readCss(node, props),
    parent: parent
      ? {
          element: parent.localName,
          selector: selectorFor(parent).slice(0, 8000),
          styles: readCss(parent, parentProps),
        }
      : null,
    nearby: "",
    pseudos: ["::before", "::after"].map((name) => ({
      name,
      styles: readCss(node, pseudoProps, name),
    })),
    capturedAt: new Date().toISOString(),
    source: null,
    revision: project.baseSha,
  };
}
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
export function gapFor(first: Element, second: Element) {
  const a = first.getBoundingClientRect(),
    b = second.getBoundingClientRect();
  const gaps: { axis: "x" | "y"; value: number; points: Point[] }[] = [];
  if (a.right <= b.left || b.right <= a.left) {
    const [left, right] = a.left <= b.left ? [a, b] : [b, a];
    const low = Math.max(a.top, b.top),
      high = Math.min(a.bottom, b.bottom);
    const y =
      high >= low
        ? (low + high) / 2
        : (a.top + a.height / 2 + b.top + b.height / 2) / 2;
    gaps.push({
      axis: "x",
      value: right.left - left.right,
      points: [
        { x: left.right, y },
        { x: right.left, y },
      ],
    });
  }
  if (a.bottom <= b.top || b.bottom <= a.top) {
    const [top, bottom] = a.top <= b.top ? [a, b] : [b, a];
    const low = Math.max(a.left, b.left),
      high = Math.min(a.right, b.right);
    const x =
      high >= low
        ? (low + high) / 2
        : (a.left + a.width / 2 + b.left + b.width / 2) / 2;
    gaps.push({
      axis: "y",
      value: bottom.top - top.bottom,
      points: [
        { x, y: top.bottom },
        { x, y: bottom.top },
      ],
    });
  }
  return { boxes: [a, b], gaps };
}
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
      "Image capture needs an HTML element. The CSS snapshot is still available."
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
      "The image is too large to attach. The comment and CSS snapshot are still available."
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
    const node = resolve(anchor.selector);
    if (!visible(node)) return null;
    const box = node.getBoundingClientRect();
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
