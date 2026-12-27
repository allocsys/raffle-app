import { describe, expect, it } from "vitest";
import {
  normalizePaymentConfig,
  paymentConfigBody,
  validatePaymentConfig,
} from "./paymentConfig";

describe("admin payment config", () => {
  it("normalizes wrapped and bare shapes, blanks to null", () => {
    const c = normalizePaymentConfig({
      paymentConfig: {
        paymentInstructions: { irr: "Card …", crypto: "  " },
        supportUrl: "https://example.com/help",
        supportUsername: "@MadSupport",
        termsUrl: null,
      },
    });
    expect(c.paymentInstructions.irr).toBe("Card …");
    expect(c.paymentInstructions.crypto).toBeNull();
    expect(c.supportUsername).toBe("MadSupport");
    expect(c.termsUrl).toBeNull();
  });
  it("body clears blank fields with null", () => {
    const body = paymentConfigBody({
      instructions: {
        bank_transfer: "", crypto: "", crypto_usdt: "T…", crypto_bnb: "", irr: "کارت", other: "",
      },
      supportUrl: "",
      supportUsername: "@help_bot",
      termsUrl: "https://example.com/terms",
    });
    expect(body.paymentInstructions.bank_transfer).toBeNull();
    expect(body.paymentInstructions.crypto_usdt).toBe("T…");
    expect(body.supportUrl).toBeNull();
    expect(body.supportUsername).toBe("help_bot");
  });
  it("validates https URLs and username", () => {
    expect(validatePaymentConfig({ supportUrl: "http://x.com", supportUsername: "", termsUrl: "" }))
      .toContain("https");
    expect(validatePaymentConfig({ supportUrl: "", supportUsername: "bad name!", termsUrl: "" }))
      .toContain("username");
    expect(validatePaymentConfig({ supportUrl: "https://x.com", supportUsername: "@good_name", termsUrl: "" }))
      .toBeNull();
  });
});
