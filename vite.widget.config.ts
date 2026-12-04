import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const round = mode === "round-view";
  return {
    plugins: [react()],
    resolve: { tsconfigPaths: true },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      copyPublicDir: false,
      emptyOutDir: !round,
      outDir: "dist/embed",
      target: "es2022",
      lib: {
        entry: round ? "src/widget/round-embed.tsx" : "src/widget/embed.ts",
        name: round ? "QAStudioRound" : "QAStudioEmbed",
        cssFileName: round ? "qa-round" : "qa-studio",
        formats: ["iife"],
        fileName: () => round ? "qa-round.js" : "qa-studio.js",
      },
    },
  };
});
