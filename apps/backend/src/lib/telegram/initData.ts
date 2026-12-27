// Validates Telegram Mini App `initData` per the standard algorithm. Hardened per audit:
// constant-time hash comparison, future auth_date rejection (small clock-skew allowance),
// and safe JSON parsing (malformed user JSON is a 401, never a thrown 500).

export interface TelegramWebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export type InitDataValidationResult =
  | { ok: true; user: TelegramWebAppUser; authDate: Date }
  | {
      ok: false;
      reason:
        | "missing_hash"
        | "missing_user"
        | "bad_signature"
        | "stale"
        | "future_auth_date"
        | "malformed_user";
    };

const encoder = new TextEncoder();
const FUTURE_SKEW_SECONDS = 60;

async function hmacSha256(
  key: ArrayBuffer | Uint8Array<ArrayBuffer>,
  message: string,
): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string comparison (lengths of hex hashes are not secret). */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function validateInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds: number,
  nowMs: number = Date.now(),
): Promise<InitDataValidationResult> {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { ok: false, reason: "missing_hash" };
  params.delete("hash");

  const checkString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = await hmacSha256(encoder.encode("WebAppData"), botToken);
  const computedHash = toHex(await hmacSha256(secretKey, checkString));
  if (!constantTimeEqual(computedHash, hash.toLowerCase())) {
    return { ok: false, reason: "bad_signature" };
  }

  const authDateSeconds = Number(params.get("auth_date"));
  if (!Number.isFinite(authDateSeconds) || authDateSeconds <= 0) {
    return { ok: false, reason: "stale" };
  }
  const ageSeconds = nowMs / 1000 - authDateSeconds;
  if (ageSeconds < -FUTURE_SKEW_SECONDS) return { ok: false, reason: "future_auth_date" };
  if (ageSeconds > maxAgeSeconds) return { ok: false, reason: "stale" };

  const userRaw = params.get("user");
  if (!userRaw) return { ok: false, reason: "missing_user" };
  let user: TelegramWebAppUser;
  try {
    const parsed = JSON.parse(userRaw) as Partial<TelegramWebAppUser>;
    if (!Number.isInteger(parsed.id) || typeof parsed.first_name !== "string") {
      return { ok: false, reason: "malformed_user" };
    }
    user = parsed as TelegramWebAppUser;
  } catch {
    return { ok: false, reason: "malformed_user" };
  }
  return { ok: true, user, authDate: new Date(authDateSeconds * 1000) };
}
