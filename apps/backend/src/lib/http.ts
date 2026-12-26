// Shared request validation helpers: malformed JSON / UUIDs become 400s, not 500s.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: string | undefined | null): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Parse a JSON body; returns null on malformed/empty/non-object bodies. */
export async function parseJsonBody<T extends Record<string, unknown>>(
  req: { json: () => Promise<unknown> },
): Promise<T | null> {
  try {
    const body = await req.json();
    if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
    return body as T;
  } catch {
    return null;
  }
}

export function isHttpsUrl(value: string, maxLength = 2048): boolean {
  if (value.length > maxLength) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

export function isValidIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && value.length >= 8 && value.length <= 128;
}
