import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// See apps/admin/src/test/setup.ts for why this is needed: without test.globals:true, RTL's own
// auto-cleanup never registers, so renders leak across tests in the same file.
afterEach(() => {
  cleanup();
});
