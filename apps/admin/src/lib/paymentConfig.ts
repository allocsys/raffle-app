// Admin payment-config (gap-fill contract):
// GET/PUT /api/admin/settings/payment-config (partial)
// { paymentInstructions:{bank_transfer,crypto,crypto_usdt,crypto_bnb,irr,other},
//   supportUrl, supportUsername, termsUrl } — null clears a field.
export const PAYMENT_INSTRUCTION_KEYS = [
  "bank_transfer",
  "crypto",
  "crypto_usdt",
  "crypto_bnb",
  "irr",
  "other",
] as const;
export type PaymentInstructionKey = (typeof PAYMENT_INSTRUCTION_KEYS)[number];

export const PAYMENT_INSTRUCTION_LABELS: Record<PaymentInstructionKey, string> = {
  bank_transfer: "Bank transfer instructions",
  crypto: "Crypto instructions (generic)",
  crypto_usdt: "Crypto USDT instructions",
  crypto_bnb: "Crypto BNB instructions",
  irr: "Toman (IRR) instructions",
  other: "Other method instructions",
};

export interface PaymentConfig {
  paymentInstructions: Record<PaymentInstructionKey, string | null>;
  supportUrl: string | null;
  supportUsername: string | null;
  termsUrl: string | null;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
function pick(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

export function normalizePaymentConfig(data: unknown): PaymentConfig {
  const raw = asRecord(data);
  const inner = asRecord(raw.paymentConfig ?? raw.config ?? raw.settings ?? raw);
  const instructions = asRecord(inner.paymentInstructions);
  return {
    paymentInstructions: Object.fromEntries(
      PAYMENT_INSTRUCTION_KEYS.map((k) => [k, pick(instructions[k])]),
    ) as Record<PaymentInstructionKey, string | null>,
    supportUrl: pick(inner.supportUrl),
    supportUsername: pick(inner.supportUsername)?.replace(/^@/, "") ?? null,
    termsUrl: pick(inner.termsUrl),
  };
}

export function emptyPaymentConfig(): PaymentConfig {
  return {
    paymentInstructions: Object.fromEntries(
      PAYMENT_INSTRUCTION_KEYS.map((k) => [k, null]),
    ) as Record<PaymentInstructionKey, string | null>,
    supportUrl: null,
    supportUsername: null,
    termsUrl: null,
  };
}

/** Form state (strings) -> PUT body; blank fields clear (null). */
export function paymentConfigBody(form: {
  instructions: Record<PaymentInstructionKey, string>;
  supportUrl: string;
  supportUsername: string;
  termsUrl: string;
}): PaymentConfig {
  return {
    paymentInstructions: Object.fromEntries(
      PAYMENT_INSTRUCTION_KEYS.map((k) => [k, pick(form.instructions[k])]),
    ) as Record<PaymentInstructionKey, string | null>,
    supportUrl: pick(form.supportUrl),
    supportUsername: pick(form.supportUsername)?.replace(/^@/, "") ?? null,
    termsUrl: pick(form.termsUrl),
  };
}

export function validatePaymentConfig(form: {
  supportUrl: string;
  supportUsername: string;
  termsUrl: string;
}): string | null {
  for (const [label, value] of [
    ["Support URL", form.supportUrl],
    ["Terms URL", form.termsUrl],
  ] as const) {
    const v = value.trim();
    if (!v) continue;
    try {
      if (new URL(v).protocol !== "https:") return `${label} must be an https URL.`;
    } catch {
      return `${label} must be a valid https URL.`;
    }
  }
  const username = form.supportUsername.trim().replace(/^@/, "");
  if (username && !/^[A-Za-z0-9_]{5,64}$/.test(username)) {
    return "Support username must be 5–64 letters, digits or underscores.";
  }
  return null;
}
