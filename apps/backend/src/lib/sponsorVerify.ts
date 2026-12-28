// Raffle Hub P4: Telegram channel verification for sponsors.
//
// Two proofs of channel admin, both best-effort and fail-closed to manual
// review (never auto-verify on error, timeout, or ambiguous response):
//  1. Bot-admin check: @SpinLetbot added as channel admin, then
//     getChatMember(channel, requester) must say creator/administrator
//     AND getChatMember(channel, bot) must say administrator/creator
//     (bot can read the channel). Also fetches getChat (title) and
//     getChatMemberCount (subscriber count) for the sponsor profile.
//  2. Verification code: sponsor posts a one-time code in the channel;
//     the bot's channel_post handler (src/bot/bot.ts) matches it against
//     the pending sponsor row. Posting to a channel requires admin, so
//     the code post itself is the proof.
//
// The fetch implementation is injectable so unit/integration tests never
// touch the live Telegram API. Avatar URLs are deliberately NOT fetched:
// Bot API file URLs embed the bot token, which must never be stored or
// served. Only the photo file_id is stored; bytes are proxied server-side
// (GET /api/sponsors/:username/avatar) so the token never leaves the API.
import { telegramFetch } from "@/lib/telegramDelivery";

export interface ChannelVerificationResult {
  /** True only when BOTH requester-admin and bot-admin are proven. */
  botVerified: boolean;
  /** True when the requester is the channel owner (creator), not just an admin. */
  requesterIsOwner?: boolean;
  channelId: number | null;
  channelTitle: string | null;
  subscriberCount: number | null;
  /** Channel photo file_id (token-free; served via avatar proxy). */
  avatarFileId: string | null;
  /** Why verification did not pass (for admin review note / logs). */
  reason: string | null;
}

export type TelegramApiFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ json: () => Promise<unknown> }>;

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

async function callTelegram<T>(
  fetchFn: TelegramApiFetch,
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
): Promise<T | null> {
  try {
    const res = await fetchFn(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => null)) as TelegramApiResponse<T> | null;
    if (!data?.ok) return null;
    return data.result ?? null;
  } catch {
    return null; // network/timeout: fail closed to manual review
  }
}

const ADMIN_STATUSES = new Set(["creator", "administrator"]);

/**
 * Best-effort bot-admin verification. `botUserId` is the numeric prefix of
 * the bot token. Any failure returns botVerified=false with a reason; the
 * sponsor application still proceeds to manual review with a code.
 */
export async function verifyChannelAdmin(input: {
  botToken: string;
  channelUsername: string;
  requesterTelegramId: number;
  fetchFn?: TelegramApiFetch;
}): Promise<ChannelVerificationResult> {
  const fetchFn = input.fetchFn ?? (telegramFetch as TelegramApiFetch);
  const chatId = `@${input.channelUsername}`;
  const botUserId = Number(input.botToken.split(":")[0]);
  const fail = (reason: string): ChannelVerificationResult => ({
    botVerified: false,
    channelId: null,
    channelTitle: null,
    subscriberCount: null,
    avatarFileId: null,
    reason,
  });
  if (!Number.isSafeInteger(botUserId) || botUserId <= 0) return fail("bot_token_malformed");

  const chat = await callTelegram<{
    id: number;
    title?: string;
    type?: string;
    photo?: { big_file_id?: string; small_file_id?: string };
  }>(fetchFn, input.botToken, "getChat", { chat_id: chatId });
  if (!chat) return fail("channel_not_found_or_bot_not_added");
  if (chat.type !== "channel") return fail("not_a_channel");

  const requester = await callTelegram<{ status: string }>(
    fetchFn,
    input.botToken,
    "getChatMember",
    { chat_id: chatId, user_id: input.requesterTelegramId },
  );
  if (!requester || !ADMIN_STATUSES.has(requester.status)) {
    return {
      ...fail("requester_not_channel_admin"),
      channelId: chat.id,
      channelTitle: chat.title ?? null,
      avatarFileId: chat.photo?.big_file_id ?? chat.photo?.small_file_id ?? null,
    };
  }
  const botMember = await callTelegram<{ status: string }>(
    fetchFn,
    input.botToken,
    "getChatMember",
    { chat_id: chatId, user_id: botUserId },
  );
  if (!botMember || !ADMIN_STATUSES.has(botMember.status)) {
    return {
      ...fail("bot_not_channel_admin"),
      channelId: chat.id,
      channelTitle: chat.title ?? null,
      avatarFileId: chat.photo?.big_file_id ?? chat.photo?.small_file_id ?? null,
    };
  }
  const subscriberCount = await callTelegram<number>(
    fetchFn,
    input.botToken,
    "getChatMemberCount",
    { chat_id: chatId },
  );
  return {
    botVerified: true,
    requesterIsOwner: requester.status === "creator",
    channelId: chat.id,
    channelTitle: chat.title ?? null,
    subscriberCount: typeof subscriberCount === "number" ? subscriberCount : null,
    avatarFileId: chat.photo?.big_file_id ?? chat.photo?.small_file_id ?? null,
    reason: null,
  };
}

/** Public channel facts; getChat works for public channels without bot membership. */
export async function fetchChannelProfile(input: {
  botToken: string;
  chatId: string;
  fetchFn?: TelegramApiFetch;
}): Promise<{
  channelTitle: string | null;
  subscriberCount: number | null;
  avatarFileId: string | null;
} | null> {
  const fetchFn = input.fetchFn ?? (telegramFetch as TelegramApiFetch);
  const payload = { chat_id: input.chatId };
  const [chat, count] = await Promise.all([
    callTelegram<{
      title?: string;
      photo?: { big_file_id?: string; small_file_id?: string };
    }>(fetchFn, input.botToken, "getChat", payload),
    callTelegram<number>(fetchFn, input.botToken, "getChatMemberCount", payload),
  ]);
  if (!chat) return null;
  return {
    channelTitle: chat.title ?? null,
    subscriberCount: typeof count === "number" ? count : null,
    avatarFileId: chat.photo?.big_file_id ?? chat.photo?.small_file_id ?? null,
  };
}

/** Whether the live Bot API check should run for this env. Tests set
 *  SPONSOR_VERIFICATION_API=off so no test ever calls Telegram. */
export function sponsorVerificationApiEnabled(env: {
  BOT_TOKEN: string;
  SPONSOR_VERIFICATION_API?: string;
}): boolean {
  if (env.SPONSOR_VERIFICATION_API === "off") return false;
  return /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(env.BOT_TOKEN);
}
