import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/app", target: "es2022", rollupOptions: { input: { studio: resolve("index.html"), sandbox: resolve("prototype/index.html") } } },
  server: {
    host: "127.0.0.1", strictPort: true,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.data/**", resolve(process.env.QA_DATA_DIR || ".data") + "/**"] },
  },
});
