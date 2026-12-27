// Item 21 (FE part): VITE_API_BASE_URL must not silently fall back to "".
// An empty base means same-origin relative /api calls, which only works when
// one service serves API + app; on the current split deploy (static app +
// separate backend) it ships a broken app with no signal. So: production
// builds fail unless the var is set to a real http(s) URL or the explicit
// "same-origin" opt-in; dev/test warn loudly instead of failing.

export const SAME_ORIGIN_API_BASE = "same-origin";

export interface ApiBaseValidationContext {
  /** Vite command: "build" | "serve". */
  command: string;
  /** Vite mode: "production" | "development" | "test" | ... */
  mode: string;
  /** App label for messages, e.g. "miniapp". */
  app: string;
}

/** Resolve the runtime base: explicit same-origin -> "", else no trailing slash. */
export function resolveApiBaseUrl(raw: string | undefined): string {
  const value = raw?.trim() ?? "";
  if (!value || value === SAME_ORIGIN_API_BASE) return "";
  return value.replace(/\/+$/, "");
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Validate VITE_API_BASE_URL at config load. Throws on production builds
 * with a missing/empty/invalid value; warns (loudly) in dev/test so local
 * work and the test suite keep running. Returns the resolved base.
 */
export function validateApiBaseUrl(
  raw: string | undefined,
  { command, mode, app }: ApiBaseValidationContext,
): string {
  const value = raw?.trim() ?? "";
  const isProdBuild = command === "build" && mode === "production";
  const hint =
    `Set VITE_API_BASE_URL to the backend origin (e.g. https://raffle-backend-3h3i.onrender.com), ` +
    `or to "${SAME_ORIGIN_API_BASE}" if one service really serves API + ${app}.`;

  if (value === SAME_ORIGIN_API_BASE) return "";
  if (value && isHttpUrl(value)) return resolveApiBaseUrl(value);

  const problem = !value
    ? `VITE_API_BASE_URL is not set for ${app}; refusing to silently ship a same-origin ("") API base.`
    : `VITE_API_BASE_URL for ${app} is not a valid http(s) URL: ${JSON.stringify(value)}.`;
  if (isProdBuild) {
    throw new Error(`[item21] ${problem} ${hint}`);
  }
  console.warn(`\n⚠️  [item21] ${problem}\n⚠️  ${hint} (warning only outside production builds)\n`);
  return resolveApiBaseUrl(value);
}

/** Backend media paths ("/api/...") must point at the API origin, not the static site. */
export function mediaUrl(url: string): string {
  if (!url.startsWith("/api/")) return url;
  return `${resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL as string | undefined)}${url}`;
}
