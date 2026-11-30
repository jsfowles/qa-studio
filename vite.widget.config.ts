import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { receiveSubmission } from "./prototype/submissions.ts";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "demo-qa-submissions",
      configureServer: (server) => {
        server.middlewares.use("/api/qa-submissions", (request, response) => {
          void receiveSubmission(request, response);
        });
      },
    },
  ],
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
