import { defineConfig, mergeConfig } from "vitest/config";
import viteConfigFn from "./vite.config";

// vite.config.ts is a callback (item 21 env validation); mergeConfig cannot
// merge callback form, so resolve it for the test command/mode first.
const viteConfig =
  typeof viteConfigFn === "function"
    ? viteConfigFn({ command: "serve", mode: "test" })
    : viteConfigFn;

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
