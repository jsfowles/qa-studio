import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    copyPublicDir: false,
    outDir: "dist/standalone",
    target: "es2022",
    lib: {
      entry: "src/widget/standalone.ts",
      name: "QAStudioEmbed",
      formats: ["iife"],
      fileName: () => "qa-studio.js",
    },
  },
});
