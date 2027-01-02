import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");

export default defineConfig({
  root: appRoot,
  resolve: {
    alias: {
      "@tauri-apps/api/core": resolve(here, "mock-core.ts"),
      "@tauri-apps/api/event": resolve(here, "mock-event.ts"),
      "@tauri-apps/api/window": resolve(here, "mock-window.ts"),
    },
  },
  build: {
    chunkSizeWarningLimit: 1400,
    outDir: resolve(here, "dist"),
    emptyOutDir: true,
  },
});
