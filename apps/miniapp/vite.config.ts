import { defineConfig, loadEnv } from "vite";
import { validateApiBaseUrl } from "./src/lib/apiBase.ts";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Mini App is served as static assets from a Cloudflare Worker (see wrangler.toml) —
// this build just needs to produce a static ./dist bundle, no SSR/server code here.
export default defineConfig(({ command, mode }) => {
  // Item 21: no silent "" API-base fallback in production builds.
  validateApiBaseUrl(loadEnv(mode, process.cwd(), "VITE_").VITE_API_BASE_URL, {
    command,
    mode,
    app: "miniapp",
  });
  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "./src"),
      },
    },
    build: {
      outDir: "dist",
      sourcemap: false, // no public prod sourcemaps (item 19); re-enable only with a private upload pipeline
    },
    server: {
      port: 5173,
    },
  };
});
