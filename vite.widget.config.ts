import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const standalone = mode === "standalone";
  const playback = mode === "playback";
  const extension = mode === "extension";
  const iife = standalone || playback || extension;
  const generated: Plugin = {
    name: "qa-trial-banner",
    generateBundle(_opts, files) {
      for (const file of Object.values(files)) {
        if (file.type === "chunk") {
          file.code = "/* eslint-disable */\n// Built with build:" + (playback ? "playback" : "standalone") + " in qa-studio.\n// prettier-ignore\n" + file.code + "\n";
        }
      }
    },
  };
  return {
    plugins: [react(), (standalone || playback) && generated],
    publicDir: extension ? "extension" : undefined,
    define: iife ? { "process.env.NODE_ENV": JSON.stringify("production") } : {},
    build: {
      outDir: extension ? "dist/chrome-extension" : playback ? "dist/playback" : standalone ? "dist/standalone" : "dist/package",
      emptyOutDir: true,
      target: "es2022",
      lib: {
        entry: extension ? "src/widget/extension.ts" : playback ? "prototype/playback.tsx" : standalone ? "src/widget/standalone.ts" : "src/widget/index.tsx",
        name: "QAStudioEmbed",
        formats: iife ? ["iife"] : ["es"],
        fileName: () => extension ? "content.js" : playback ? "qa-playback.js" : standalone ? "qa-studio.js" : "index.js",
      },
      rollupOptions: {
        external: iife ? [] : [/^react(?:\/|$)/, /^react-dom(?:\/|$)/],
      },
      minify: true,
    },
  };
});
