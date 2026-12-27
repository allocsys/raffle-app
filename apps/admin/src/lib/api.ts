// Thin fetch wrapper for the admin panel's calls to the backend Worker's /admin/* routes
// (mounted separately from the Mini App's /api/* routes, each with its own CORS origin — see
// apps/backend/src/index.ts and src/api/middleware/cors.ts for why they're split).
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? ""; // same-origin: one service serves API + app + /admin

interface ApiFetchOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  token?: string | null;
  headers?: Record<string, string>;
}

export function apiFetch(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  return fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}
