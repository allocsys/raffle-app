import { apiFetch } from "@/lib/api";

export interface CleanupSection {
  key: string;
  label: string;
  description: string;
  requires: string[];
  count: number;
}

export async function fetchCleanup(token: string): Promise<{ enabled: boolean; sections: CleanupSection[] }> {
  const res = await apiFetch(`/api/admin/cleanup?t=${Date.now()}`, { token });
  if (!res.ok) throw new Error("Couldn't load cleanup options.");
  return res.json();
}

export async function runCleanup(token: string, sections: string[], password: string): Promise<void> {
  const res = await apiFetch("/api/admin/cleanup", {
    method: "POST",
    token,
    body: JSON.stringify({ sections, password, confirm: "DELETE" }),
    headers: { "Content-Type": "application/json" },
    timeoutMs: 120_000,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.message ?? "Couldn't clean up the database.");
  }
}
