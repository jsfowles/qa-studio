import { mountWidget } from "./Widget";
import type { QAStudioProps } from "./index";

const script = document.currentScript as HTMLScriptElement | null;
let opts: Omit<QAStudioProps, "enabled"> = {};
try {
  const value: unknown = JSON.parse(script?.dataset.qaStudio || "{}");
  if (value && typeof value === "object" && !Array.isArray(value)) opts = value;
} catch {
  console.warn("Invalid feedback settings. Using defaults.");
}

function start() {
  if (window.QAStudio) return;
  const stop = mountWidget(opts);
  document.addEventListener("astro:before-swap", stop, { once: true });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
