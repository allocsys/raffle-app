import { describe, expect, it } from "vitest";
import { apiErrorMessage, formatRetryDelay, retryAfterSeconds } from "./api";

describe("429 retry parsing", () => {
  it("reads retryAfterSeconds from the body", () => {
    expect(retryAfterSeconds({ retryAfterSeconds: 30 })).toBe(30);
    expect(retryAfterSeconds({ retryAfterSeconds: "12" })).toBe(12);
    expect(retryAfterSeconds({ retryAfterSeconds: 4.2 })).toBe(5);
    expect(retryAfterSeconds({})).toBeUndefined();
    expect(retryAfterSeconds(null)).toBeUndefined();
  });

  it("falls back to the Retry-After header (seconds or HTTP-date)", () => {
    const headers = new Headers({ "Retry-After": "45" });
    expect(retryAfterSeconds({}, headers)).toBe(45);
    const now = Date.parse("2026-12-27T00:00:00Z");
    const dated = new Headers({ "Retry-After": "Sun, 27 Dec 2026 00:02:00 GMT" });
    expect(retryAfterSeconds({}, dated, now)).toBe(120);
    // Body wins over header.
    expect(retryAfterSeconds({ retryAfterSeconds: 5 }, headers)).toBe(5);
  });

  it("formats delays compactly", () => {
    expect(formatRetryDelay(9)).toBe("9s");
    expect(formatRetryDelay(60)).toBe("1 minute");
    expect(formatRetryDelay(150)).toBe("3 minutes");
  });
});

describe("apiErrorMessage", () => {
  it("appends the retry wait to 429 messages", () => {
    expect(
      apiErrorMessage(
        { error: "rate_limited", retryAfterSeconds: 30, message: "Too many broadcasts." },
        "Couldn't send broadcast.",
        429,
      ),
    ).toBe("Too many broadcasts. Retry in 30s.");
    expect(apiErrorMessage({}, "Couldn't send broadcast.", 429, new Headers({ "Retry-After": "90" }))).toBe(
      "Too many requests — slow down a moment. Retry in 2 minutes.",
    );
  });

  it("detects rate limiting from the body alone and doesn't double-append", () => {
    expect(apiErrorMessage({ retryAfterSeconds: 10, message: "Wait." }, "Failed.")).toBe(
      "Wait. Retry in 10s.",
    );
    expect(
      apiErrorMessage({ retryAfterSeconds: 10, message: "Retry later." }, "Failed.", 429),
    ).toBe("Retry later.");
  });

  it("keeps normal messages and hides bare error codes", () => {
    expect(apiErrorMessage({ message: "Listing is closed." }, "Failed.", 400)).toBe(
      "Listing is closed.",
    );
    expect(apiErrorMessage({ error: "invalid_credentials" }, "Couldn't sign in.", 401)).toBe(
      "Couldn't sign in.",
    );
    expect(apiErrorMessage(null, "Failed.", 500)).toBe("Failed.");
  });
});
