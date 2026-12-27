// Sponsor channel picture: avatar path, image fallback and lazy backfill (#113).
import type { db } from "@/lib/db/client";
import { isTelegramPageUrl } from "@/lib/sponsor";
import { fetchChannelProfile, type TelegramApiFetch } from "@/lib/sponsorVerify";

export function sponsorAvatarPath(username: string): string {
  return `/api/sponsors/${username}/avatar`;
}

/** The sponsor-supplied image wins; otherwise the channel picture. */
export function displayImageUrl(
  imageUrl: string | null | undefined,
  sponsorUsername: string | null | undefined,
): string | null {
  if (imageUrl && !isTelegramPageUrl(imageUrl)) return imageUrl;
  return sponsorUsername ? sponsorAvatarPath(sponsorUsername) : null;
}

/**
 * Best-effort refresh of the stored photo file_id, title and subscriber
 * count. Never throws. Returns the photo file_id, or null if unavailable.
 */
export async function refreshChannelProfile(
  sql: ReturnType<typeof db>,
  botToken: string,
  sponsor: { id: string; channel_id: string | number | null; channel_username: string },
  fetchFn?: TelegramApiFetch,
): Promise<string | null> {
  try {
    // Prefer the numeric id: a username can be reassigned to another channel.
    const profile = await fetchChannelProfile({
      botToken,
      chatId: sponsor.channel_id ? String(sponsor.channel_id) : `@${sponsor.channel_username}`,
      fetchFn,
    });
    if (!profile) return null;
    await sql`
      update sponsors set
        avatar_file_id = coalesce(${profile.avatarFileId}, avatar_file_id),
        channel_title = coalesce(${profile.channelTitle}, channel_title),
        subscriber_count = coalesce(${profile.subscriberCount}, subscriber_count),
        updated_at = now()
      where id = ${sponsor.id}
    `;
    return profile.avatarFileId;
  } catch {
    return null;
  }
}
