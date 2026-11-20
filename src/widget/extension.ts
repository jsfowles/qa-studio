import { mountWidget } from "./Widget";
import type { DraftStore } from "./drafts";
declare global {
  interface Window {
    qaStudioExtensionStore?: DraftStore;
  }
}

if (window.QAStudio) {
  window.QAStudio.destroy();
} else if (!document.getElementById("qa-studio-root")) {
  if (!isSecureContext) throw new Error("QA Studio requires HTTPS or localhost.");

  // The extension's isolated world keeps drafts outside the site's storage.
  if (!window.qaStudioExtensionStore) {
    const values = new Map<string, string>();
    window.qaStudioExtensionStore = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
      keys: () => [...values.keys()],
    };
  }
  mountWidget({}, {
    store: window.qaStudioExtensionStore,
    studioUrl: import.meta.env.VITE_QA_EXTENSION_STUDIO_URL,
  });
}
