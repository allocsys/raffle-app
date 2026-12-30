import { describe, expect, it } from "vitest";
import { finalHourCountdown, formatMmSs, mapDrawState, maskedWinnerLabel, maskWinnerName } from "./drawReveal";

describe("finalHourCountdown", () => {
  it("shows mm:ss only inside the final hour", () => {
    expect(finalHourCountdown(3600_000)).toBe("60:00");
    expect(finalHourCountdown(59 * 60_000 + 5000)).toBe("59:05");
    expect(finalHourCountdown(1000)).toBe("00:01");
    expect(finalHourCountdown(3600_001)).toBeNull();
    expect(finalHourCountdown(0)).toBeNull();
    expect(finalHourCountdown(-5)).toBeNull();
  });
  it("formats mm:ss", () => {
    expect(formatMmSs(0)).toBe("00:00");
    expect(formatMmSs(61_000)).toBe("01:01");
  });
});

describe("mapDrawState", () => {
  it("reveals only a persisted completed outcome", () => {
    expect(mapDrawState({ status: "completed", winningTicketNumber: 7 })).toBe("reveal");
    expect(mapDrawState({ status: "completed", winningTicketNumber: null })).toBe("drawing");
    expect(mapDrawState({ status: "pending", winningTicketNumber: 7 })).toBe("drawing");
  });
  it("maps drawing/sold_out/rerolled/refunded states", () => {
    expect(mapDrawState({ status: "drawing" })).toBe("drawing");
    expect(mapDrawState({ status: "sold_out" })).toBe("drawing");
    expect(mapDrawState({ status: "rerolled" })).toBe("rerolled");
    expect(mapDrawState({ status: "refunded" })).toBe("refunded");
    expect(mapDrawState(null)).toBe("drawing");
    expect(mapDrawState({ status: "whatever" })).toBe("drawing");
  });
});

describe("winner masking", () => {
  it("masks like the winners wall", () => {
    expect(maskWinnerName("Sara Ahmadi")).toBe("Sara A.");
    expect(maskWinnerName("12345")).toBe("");
    expect(maskWinnerName("Sara Ahmadi (@sara_k)")).toBe("Sara A. (@s***)");
    expect(maskWinnerName("Sara (@s***)")).toBe("Sara (@s***)");
    expect(maskedWinnerLabel({ winnerFirstName: "Sara Ahmadi" }, "A player")).toBe("Sara A.");
    expect(maskedWinnerLabel({ winnerUsername: "sara_ahmadi" }, "A player")).toBe("@sar•••");
    expect(maskedWinnerLabel({ winnerUsername: "12345" }, "A player")).toBe("A player");
    expect(maskedWinnerLabel({}, "A player")).toBe("A player");
  });
});

describe("rerolled draws with a winner", () => {
  it("reveals them", () => {
    expect(mapDrawState({ status: "rerolled", winningTicketNumber: 3 })).toBe("reveal");
  });
});
