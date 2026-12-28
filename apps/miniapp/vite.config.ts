import { defineConfig, loadEnv } from "vite";
import { validateApiBaseUrl } from "./src/lib/apiBase.ts";
import react from "@vitejs/plugin-react";
import path from "node:path";
import fs from "node:fs";

/** Inlines lib/i18n/splash/<code>.json into index.html (the splash runs before the bundle). */
function splashStrings() {
  const dir = path.resolve(import.meta.dirname, "./src/lib/i18n/splash");
  return {
    name: "splash-strings",
    transformIndexHtml(html: string) {
      const all = Object.fromEntries(
        fs.readdirSync(dir).map((f) => [f.replace(".json", ""), JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))]),
      );
      return html.replace("__SPLASH_STRINGS__", () => JSON.stringify(all).replace(/</g, "\\u003c"));
    },
  };
}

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
    plugins: [react(), splashStrings()],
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
