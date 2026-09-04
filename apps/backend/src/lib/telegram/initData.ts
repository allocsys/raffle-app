// Validates Telegram Mini App `initData` per the standard algorithm (plan.md Tech Stack —
// `initData` validation). The frontend sends the raw `Telegram.WebApp.initData` string as an
// `Authorization: tma <initData>` header on every cross-origin API call; this runs server-side,
// per request, with no session store or JWT layer (stateless — HMAC-SHA256 is cheap enough that
// a second trust mechanism isn't worth the complexity unless a concrete need shows up later).

export interface TelegramWebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export type InitDataValidationResult =
  | { ok: true; user: TelegramWebAppUser; authDate: Date }
  | { ok: false; reason: "missing_hash" | "missing_user" | "bad_signature" | "stale" };

const encoder = new TextEncoder();

async function hmacSha256(key: ArrayBuffer | Uint8Array, message: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param initData Raw query-string-shaped value of `Telegram.WebApp.initData`.
 * @param botToken The bot's token, used to derive the HMAC secret key.
 * @param maxAgeSeconds Reject if `auth_date` is older than this. Callers should pass a short
 *   window for write actions (buying tickets) and a more lenient one for read-only views, per
 *   plan.md's `initData` validation notes.
 */
export async function validateInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds: number,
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

  if (computedHash !== hash) return { ok: false, reason: "bad_signature" };

  const authDateRaw = params.get("auth_date");
  const authDate = authDateRaw ? new Date(Number(authDateRaw) * 1000) : new Date(0);
  const ageSeconds = (Date.now() - authDate.getTime()) / 1000;
  if (ageSeconds > maxAgeSeconds) return { ok: false, reason: "stale" };

  const userRaw = params.get("user");
  if (!userRaw) return { ok: false, reason: "missing_user" };

  const user = JSON.parse(userRaw) as TelegramWebAppUser;
  return { ok: true, user, authDate };
}
