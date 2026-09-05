import { defineConfig } from "vitest/config";

// Pure-logic unit tests only (password hashing, JWT signing) -- these don't touch D1/Hyperdrive
// or any Workers-runtime-only API, so plain Node is sufficient and much faster than spinning up
// @cloudflare/vitest-pool-workers. If route/middleware tests are added later that need the real
// Workers runtime (e.g. exercising a Hono app against actual bindings), that's a separate,
// heavier pool config -- don't retrofit it onto this one.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
