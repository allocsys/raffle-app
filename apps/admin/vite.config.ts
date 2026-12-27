import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Admin Panel is served as static assets from its own Cloudflare Worker (see wrangler.toml) —
// deployed independently from apps/miniapp and apps/backend. This is the one surface with its own
// login/password auth (not Telegram-initData-based, see design.md screen 14) — no Telegram SDK
// script here, unlike apps/miniapp/index.html.
export default defineConfig({
  base: "/admin/", // served by the backend service under /admin (single deployment)
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false, // no public prod sourcemaps (item 19); re-enable only with a private upload pipeline
  },
  server: {
    port: 5174,
  },
});
