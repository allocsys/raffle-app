import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Mini App is served as static assets from a Cloudflare Worker (see wrangler.toml) —
// this build just needs to produce a static ./dist bundle, no SSR/server code here.
export default defineConfig({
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
    port: 5173,
  },
});
