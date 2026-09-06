// Thin fetch wrapper for the Mini App's calls to the backend Worker's /api/* routes,
// attaching the Telegram initData as an `Authorization: tma <initData>` header via telegram.ts.
// Mirrors apps/admin/src/lib/api.ts's pattern.

import { getInitData } from "@/lib/telegram";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL as string;

interface ApiFetchOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
}

export function apiFetch(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const initData = getInitData();
  if (initData) {
    headers.Authorization = `tma ${initData}`;
  }

  return fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}
