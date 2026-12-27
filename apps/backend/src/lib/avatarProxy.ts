// Token-free sponsor avatar proxy helpers. The bot token is used only
// server-side to resolve/download the Telegram file; it never appears in
// any response, redirect, or stored URL. SSRF-safe: the download host is
// fixed to api.telegram.org and the file_path returned by getFile must
// match a strict pattern (no scheme, host, or traversal).
export const TELEGRAM_FILE_PATH_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/;

export function isSafeTelegramFilePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= 300 &&
    TELEGRAM_FILE_PATH_RE.test(path) &&
    !path.includes("..")
  );
}

export type AvatarFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get: (name: string) => string | null };
  json: () => Promise<unknown>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}>;

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

/** Resolve + download avatar bytes. Returns null on any failure. */
export async function fetchTelegramAvatar(
  botToken: string,
  fileId: string,
  fetchFn: AvatarFetch = fetch as unknown as AvatarFetch,
): Promise<{ bytes: ArrayBuffer; contentType: string } | null> {
  try {
    const meta = await fetchFn(`https://api.telegram.org/bot${botToken}/getFile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file_id: fileId }),
    });
    if (!meta.ok) return null;
    const data = (await meta.json().catch(() => null)) as {
      ok?: boolean;
      result?: { file_path?: unknown; file_size?: unknown };
    } | null;
    const filePath = data?.result?.file_path;
    if (!data?.ok || !isSafeTelegramFilePath(filePath)) return null;
    if (typeof data.result?.file_size === "number" && data.result.file_size > MAX_AVATAR_BYTES) {
      return null;
    }
    const file = await fetchFn(`https://api.telegram.org/file/bot${botToken}/${filePath}`);
    if (!file.ok) return null;
    const contentType = file.headers.get("content-type") ?? "";
    if (!contentType.startsWith("image/")) return null;
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_AVATAR_BYTES) return null;
    return { bytes, contentType };
  } catch {
    return null;
  }
}
