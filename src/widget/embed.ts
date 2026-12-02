import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Widget, type WidgetConfig } from "./components/Widget";
import { capturePageUrl } from "./capture";
import { defaultBreakpoints } from "./model";
import { connectProject } from "./send-round";
import { animateLayout } from "./animate-layout";
import styles from "./components/Widget.module.scss";
import widgetCss from "./components/Widget.module.scss?inline";
import editorCss from "./components/CommentEditor.module.scss?inline";
import toolbarCss from "./components/ReviewToolbar.module.scss?inline";
import panelCss from "./components/ReviewPanel.module.scss?inline";
import overlayCss from "./components/PageOverlay.module.scss?inline";

type WidgetOptions = {
  brand?: WidgetConfig["brand"];
  breakpoints?: WidgetConfig["breakpoints"];
};

declare global {
  interface Window {
    QAStudio?: { destroy(): void };
  }
}

const mountWidget = (opts: WidgetOptions = {}) => {
  if (window.QAStudio) return;
  const host = document.createElement("div");
  host.id = "qa-studio-root";
  const brand = {
    name:
      typeof opts.brand?.name === "string"
        ? opts.brand.name.trim().slice(0, 160)
        : undefined,
    logo: typeof opts.brand?.logo === "string" ? opts.brand.logo : undefined,
  };
  const accent = opts.brand?.accent;
  if (typeof accent === "string" && /^#[\da-f]{6}$/i.test(accent)) {
    const rgb = [1, 3, 5].map((i) => {
      const channel = parseInt(accent.slice(i, i + 2), 16) / 255;
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    const light = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    host.style.setProperty("--qa-accent", accent);
    host.style.setProperty("--qa-on-accent", light > 0.179 ? "#000" : "#fff");
  }
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `${widgetCss}\n${editorCss}\n${toolbarCss}\n${panelCss}\n${overlayCss}`;
  shadow.append(style);
  const mount = document.createElement("div");
  mount.className = styles.widget;
  shadow.append(mount);
  const dockHost = () => {
    const current = host.parentElement;
    const modal = document.activeElement?.closest("dialog:modal") ??
      (current?.matches("dialog:modal") ? current : document.querySelector("dialog:modal"));
    const parent = modal ?? document.body;
    if (parent === current) return;

    // Native modals make the rest of the page inert. Keep the widget in the dialog
    // and use the top layer so the dialog's transform or overflow can't clip it.
    parent.append(host);
    host.popover = modal ? "manual" : null;
    if (modal) host.showPopover();
  };
  host.addEventListener("click", (event) => {
    // Some dialogs treat any click outside their bounds as a backdrop click.
    if (host.popover) event.stopPropagation();
  });
  dockHost();
  document.addEventListener("focusin", dockHost);
  document.addEventListener("close", dockHost, true);
  const cfg: WidgetConfig = {
    connection: projectId && studio ? connectProject(studio, {
      id: projectId,
      pr: script?.dataset.pr?.trim().match(/^[1-9]\d{0,9}$/)?.[0],
      branch: script?.dataset.branch?.trim().slice(0, 255) || undefined,
      deploy: script?.dataset.deploy?.trim().match(/^[A-Za-z0-9-]{1,64}$/)?.[0],
      commit: script?.dataset.commit?.trim().match(/^[0-9a-f]{7,40}$/)?.[0],
    }) : undefined,
    breakpoints: opts.breakpoints || defaultBreakpoints,
    brand,
    host,
    shadow,
  };
  const root = createRoot(mount);
  const stopMotion = animateLayout(mount);
  let disposed = false;
  const api = {
    destroy() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      stopMotion();
      document.removeEventListener("focusin", dockHost);
      document.removeEventListener("close", dockHost, true);
      host.remove();
      if (window.QAStudio === api) delete window.QAStudio;
      queueMicrotask(() => root.unmount());
    },
  };
  let page = "";
  const render = () => {
    page = capturePageUrl();
    root.render(createElement(Widget, { key: page, cfg }));
  };
  const timer = window.setInterval(() => {
    // A dialog can also leave the DOM without firing a close event.
    if (!host.isConnected || (host.popover && !host.parentElement?.matches("dialog:modal"))) dockHost();
    if (page !== capturePageUrl()) render();
  }, 250);
  window.QAStudio = api;
  render();
};

const script = document.currentScript as HTMLScriptElement | null;
let opts: WidgetOptions = {};
try {
  const value: unknown = JSON.parse(script?.dataset.qaStudio || "{}");
  if (value && typeof value === "object" && !Array.isArray(value)) opts = value;
} catch {
  console.warn("Invalid feedback settings. Using defaults.");
}

const projectId = script?.dataset.project?.trim();
const studio = script?.src ? new URL(script.src).origin : undefined;
const start = () => mountWidget(opts);

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
