import { describe, expect, it, vi } from "vitest";
import { resolveApiBaseUrl, validateApiBaseUrl } from "./apiBase";

const prod = { command: "build", mode: "production", app: "test-app" };
const dev = { command: "serve", mode: "development", app: "test-app" };
const test = { command: "serve", mode: "test", app: "test-app" };

describe("resolveApiBaseUrl", () => {
  it("maps explicit same-origin and unset to empty base", () => {
    expect(resolveApiBaseUrl("same-origin")).toBe("");
    expect(resolveApiBaseUrl(undefined)).toBe("");
    expect(resolveApiBaseUrl("  ")).toBe("");
  });
  it("strips trailing slashes so `${base}/api` never doubles", () => {
    expect(resolveApiBaseUrl("https://api.example.com/")).toBe("https://api.example.com");
    expect(resolveApiBaseUrl(" https://api.example.com/// ")).toBe("https://api.example.com");
  });
});

describe("validateApiBaseUrl", () => {
  it("accepts a real URL and explicit same-origin in prod builds", () => {
    expect(validateApiBaseUrl("https://api.example.com/", prod)).toBe("https://api.example.com");
    expect(validateApiBaseUrl("same-origin", prod)).toBe("");
  });
  it("fails production builds when unset or empty (no silent fallback)", () => {
    expect(() => validateApiBaseUrl(undefined, prod)).toThrow(/VITE_API_BASE_URL is not set/);
    expect(() => validateApiBaseUrl("", prod)).toThrow(/VITE_API_BASE_URL is not set/);
    expect(() => validateApiBaseUrl("   ", prod)).toThrow(/same-origin/);
  });
  it("fails production builds on a malformed value", () => {
    expect(() => validateApiBaseUrl("api.example.com", prod)).toThrow(/not a valid http\(s\) URL/);
    expect(() => validateApiBaseUrl("ftp://api.example.com", prod)).toThrow(/not a valid/);
  });
  it("warns instead of failing in dev and test", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(validateApiBaseUrl(undefined, dev)).toBe("");
    expect(validateApiBaseUrl(undefined, test)).toBe("");
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
