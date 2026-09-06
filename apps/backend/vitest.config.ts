import { defineConfig } from "vitest/config";
import path from "node:path";

// Pure-logic unit tests only (password hashing, JWT signing) -- these don't touch D1/Hyperdrive
// or any Workers-runtime-only API, so plain Node is sufficient and much faster than spinning up
// @cloudflare/vitest-pool-workers. If route/middleware tests are added later that need the real
// Workers runtime (e.g. exercising a Hono app against actual bindings), that's a separate,
// heavier pool config -- don't retrofit it onto this one.
export default defineConfig({
  resolve: {
    // Mirrors tsconfig.json's "paths": { "@/*": ["./src/*"] } -- tsc/wrangler's bundler already
    // understand that mapping, but vitest doesn't read tsconfig paths on its own, so any test
    // that transitively imports a file using the `@/` alias (e.g. consumer.test.ts -> consumer.ts
    // -> `@/lib/db/client`) fails to resolve without this.
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
