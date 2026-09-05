import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// vitest.config.ts doesn't set test.globals:true (explicit imports elsewhere in this repo), so
// @testing-library/react's own auto-cleanup -- which only registers if it finds a *global*
// afterEach -- never fires on its own here. Register it explicitly instead, or renders from
// earlier tests in the same file leak into later ones (duplicate DOM nodes, flaky selectors).
afterEach(() => {
  cleanup();
});
