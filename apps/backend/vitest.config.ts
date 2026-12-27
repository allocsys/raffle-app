import { defineConfig } from "vitest/config";
import path from "node:path";

// Unit + route-harness tests run anywhere; *.integration.test.ts suites
// need TEST_DATABASE_URL (disposable migrated Postgres) and skip without
// it locally -- CI's integration job sets REQUIRE_INTEGRATION=1 so a
// missing URL fails the run instead of skipping silently (item 17, see
// src/test/setup.ts).
export default defineConfig({
  resolve: {
    // Mirrors tsconfig.json's "paths": { "@/*": ["./src/*"] }.
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["./src/test/setup.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/test/**", "src/server.ts"],
      // Coverage floor (item 17): measured baseline 41.4% lines / 40.2%
      // statements / 40.8% functions / 34.6% branches; floor sits just
      // under it so
      // regressions fail CI; raise it as route/integration coverage grows.
      // Integration suites are excluded from the unit coverage run, so
      // this floor reflects DB-free coverage only.
      thresholds: {
        lines: 40,
        statements: 38,
        functions: 38,
        branches: 32,
      },
    },
  },
});
