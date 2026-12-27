import { describe, expect, it } from "vitest";
import { TelegramPacer, classifyTelegramError, telegramError } from "./telegramDelivery";

describe("classifyTelegramError", () => {
  it("429 honors retry_after from Bot API body", () => {
    expect(
      classifyTelegramError({
        ok: false,
        error_code: 429,
        description: "Too Many Requests: retry after 17",
        parameters: { retry_after: 17 },
      }),
    ).toEqual({
      kind: "rate_limited",
      status: 429,
      retryAfterSeconds: 17,
      message: "Too Many Requests: retry after 17",
    });
  });

  it("429 from grammY GrammyError shape; missing retry_after defaults to 1s", () => {
    const err = Object.assign(new Error("Call to 'sendMessage' failed! (429: Too Many Requests)"), {
      error_code: 429,
      description: "Too Many Requests",
      parameters: {},
    });
    const c = classifyTelegramError(err);
    expect(c.kind).toBe("rate_limited");
    expect(c.retryAfterSeconds).toBe(1);
  });

  it("400 and 403 are terminal", () => {
    expect(
      classifyTelegramError({ error_code: 400, description: "Bad Request: chat not found" }).kind,
    ).toBe("terminal");
    expect(
      classifyTelegramError({
        error_code: 403,
        description: "Forbidden: bot was blocked by the user",
      }).kind,
    ).toBe("terminal");
    expect(
      classifyTelegramError({ status: 403, body: { error_code: 403, description: "Forbidden" } })
        .kind,
    ).toBe("terminal");
  });

  it("5xx, network and timeout errors are retryable", () => {
    expect(classifyTelegramError({ error_code: 502, description: "Bad Gateway" }).kind).toBe(
      "retryable",
    );
    expect(classifyTelegramError(new TypeError("fetch failed")).kind).toBe("retryable");
    expect(classifyTelegramError(new DOMException("timed out", "TimeoutError")).kind).toBe(
      "retryable",
    );
    expect(classifyTelegramError(new DOMException("aborted", "AbortError")).kind).toBe("retryable");
    expect(classifyTelegramError(null).kind).toBe("retryable");
    expect(classifyTelegramError("boom").kind).toBe("retryable");
  });

  it("telegramError wraps once and preserves classification", () => {
    const wrapped = telegramError({
      error_code: 429,
      description: "slow down",
      parameters: { retry_after: 3 },
    });
    expect(wrapped.kind).toBe("rate_limited");
    expect(wrapped.retryAfterSeconds).toBe(3);
    expect(telegramError(wrapped)).toBe(wrapped);
  });
});

describe("TelegramPacer", () => {
  function fakeClock() {
    let now = 0;
    const sleeps: number[] = [];
    return {
      now: () => now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
      },
      sleeps,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it("first send is immediate; same chat waits 1s, other chat only global slot", async () => {
    const clock = fakeClock();
    const pacer = new TelegramPacer({ now: clock.now, sleep: clock.sleep });
    await pacer.acquire("chat-a"); // t=0
    expect(clock.sleeps).toEqual([]);
    await pacer.acquire("chat-b"); // global 25/s -> next slot +40ms
    expect(clock.sleeps).toEqual([40]);
    await pacer.acquire("chat-a"); // per-chat 1/s -> t=1000, waited 960 from t=40
    expect(clock.sleeps).toEqual([40, 960]);
  });

  it("global cap spaces a burst across distinct chats at 25/s", async () => {
    // Clock frozen at 0, sleep only records: reservations alone must space
    // the burst, distinct slots even before any sleep resolves.
    const sleeps: number[] = [];
    const pacer = new TelegramPacer({
      now: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await Promise.all(Array.from({ length: 26 }, (_, i) => pacer.acquire(`chat-${i}`)));
    // 26th send reserved at t=1000ms (25 intervals of 40ms).
    expect(Math.max(...sleeps)).toBe(1000);
    expect(sleeps).toHaveLength(25);
  });

  it("idle time refills: no wait after a quiet period", async () => {
    const clock = fakeClock();
    const pacer = new TelegramPacer({ now: clock.now, sleep: clock.sleep });
    await pacer.acquire("chat-a");
    clock.advance(60_000);
    await pacer.acquire("chat-a");
    expect(clock.sleeps).toEqual([]);
  });
});
