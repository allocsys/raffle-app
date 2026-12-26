// Mini App session exchange: POST /api/auth/session trades fresh Telegram initData
// (<= 5 min old) for a 12h HMAC-signed session token, so writes no longer die 60s after
// the Mini App launches (initData itself never refreshes while browsing). The signing key
// is derived from BOT_TOKEN with a domain-separation label; no new secret to provision.
import type { TelegramWebAppUser } from "@/lib/telegram/initData";

export const SESSION_TTL_SECONDS = 12 * 60 * 60;
const encoder = new TextEncoder();

export interface SessionPayload {
  sub: number; // telegram_id
  username: string | null;
  first_name: string;
  last_name: string | null;
  language_code: string | null;
  iat: number;
  exp: number;
}

function b64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(value: string): Uint8Array {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function signingKey(botToken: string): Promise<CryptoKey> {
  const material = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`raffle-session-v1:${botToken}`),
  );
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function issueSessionToken(
  user: TelegramWebAppUser,
  botToken: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: number }> {
  const payload: SessionPayload = {
    sub: user.id,
    username: user.username ?? null,
    first_name: user.first_name,
    last_name: user.last_name ?? null,
    language_code: user.language_code ?? null,
    iat: nowSeconds,
    exp: nowSeconds + SESSION_TTL_SECONDS,
  };
  const body = b64urlEncode(encoder.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await signingKey(botToken), encoder.encode(body));
  return { token: `${body}.${b64urlEncode(new Uint8Array(sig))}`, expiresAt: payload.exp * 1000 };
}

export async function verifySessionToken(
  token: string,
  botToken: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<TelegramWebAppUser | null> {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      await signingKey(botToken),
      b64urlDecode(sig) as BufferSource,
      encoder.encode(body),
    );
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as SessionPayload;
    if (!Number.isInteger(payload.sub) || payload.exp <= nowSeconds) return null;
    return {
      id: payload.sub,
      first_name: payload.first_name,
      username: payload.username ?? undefined,
      last_name: payload.last_name ?? undefined,
      language_code: payload.language_code ?? undefined,
    };
  } catch {
    return null;
  }
}
