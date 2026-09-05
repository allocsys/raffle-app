import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

// Merges into vite.config.ts rather than duplicating the react() plugin / "@/*" alias --
// component tests need the exact same JSX/alias resolution the real app build uses.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      include: ["src/**/*.test.tsx", "src/**/*.test.ts"],
    },
  }),
);
