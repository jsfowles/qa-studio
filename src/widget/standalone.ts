import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Widget, type WidgetConfig } from "./components/Widget";
import { pageUrl } from "./drafts";
import { defaultBreakpoints } from "./model";
import { ProjectWidget } from "./components/ProjectWidget";
import { animateLayout } from "./motion";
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
    QAStudio?: { pagePath: string; destroy(): void };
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
  document.body.append(host);
  const cfg: WidgetConfig = {
    review: { pr: script?.dataset.pr?.trim() || undefined, branch: script?.dataset.branch?.trim() || undefined },
    breakpoints: opts.breakpoints || defaultBreakpoints,
    brand,
    host,
    shadow,
  };
  if (/^\/prototype(?:\/(?:index\.html)?)?$/.test(location.pathname) && document.getElementById("qa-demo")) {
    cfg.submit = {
      send: async (json, canLeavePage) => {
        const response = await fetch("/api/qa-submissions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: json,
          signal: AbortSignal.timeout(20_000),
        }).catch(() => null);
        if (response?.status === 401) {
          if (!canLeavePage()) {
            throw new Error("Finish editing and save your drafts before signing in. If browser storage is unavailable, use Copy JSON to keep them.");
          }
          const returnTo = `${location.pathname}${location.search}${location.hash}`;
          const params = new URLSearchParams({ for: "demo", returnTo });
          location.assign(`/sign-in?${params}`);
          return false;
        }
        if (response?.status === 413) {
          throw new Error("This submission is too large. Remove an attachment and try again.");
        }
        if (response?.status === 429) {
          throw new Error("This demo has reached its submission limit. You can still copy your QA as JSON.");
        }
        if (response?.status !== 201 && response?.status !== 200) {
          throw new Error("QA couldn’t be submitted. Your drafts are kept. Try again.");
        }
        if (!response.headers.get("Content-Type")?.startsWith("application/json")) {
          throw new Error("The demo receiver is unavailable. Your drafts are kept.");
        }
        return true;
      },
    };
  }
  const root = createRoot(mount);
  const stopMotion = animateLayout(mount);
  let disposed = false;
  const api = {
    pagePath: location.pathname,
    destroy() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      stopMotion();
      host.remove();
      if (window.QAStudio === api) delete window.QAStudio;
      queueMicrotask(() => root.unmount());
    },
  };
  let page = "";
  const render = () => {
    page = pageUrl();
    api.pagePath = location.pathname;
    if (projectId && studio) {
      root.render(createElement(ProjectWidget, { page, project: projectId, studio, cfg }));
    } else if (localDemo) {
      root.render(createElement(Widget, { key: page, cfg }));
    }

  };
  const timer = window.setInterval(() => {
    if (page !== pageUrl()) render();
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
const localDemo = (!studio || studio === location.origin) && /^\/prototype(?:\/|$)/.test(location.pathname) && Boolean(document.getElementById("qa-demo"));
const start = () => {
  if ((projectId && studio) || localDemo) mountWidget(opts);
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
