// Admin Panel auth — deliberately independent of Telegram `initData` auth used by the Mini App
// (see plan.md "Admin Panel" section: "admin access shouldn't ride on a Telegram identity").
// Talks to the real backend (apps/backend/src/api/routes/adminAuth.ts). Session is a JWT kept in
// sessionStorage (audit: a 7-day token in localStorage survived browser restarts and widened the
// XSS blast radius; sessionStorage clears when the tab closes). A stored token is re-validated
// against GET /admin/auth/me on mount, and an expired `exp` claim is dropped without a request.
// The backend should still shorten TTL / add revocation + MFA.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { apiFetch } from "@/lib/api";

const TOKEN_STORAGE_KEY = "admin_session_token";

interface AdminIdentity {
  id: string;
  username: string;
  email: string | null;
}

type LoginResult = { ok: true } | { ok: false; error: string };

interface AuthContextValue {
  isAuthenticated: boolean;
  isRestoringSession: boolean;
  admin: AdminIdentity | null;
  /** Bearer token for authenticated calls to /admin/* routes beyond auth itself (e.g. settings,
   * listings) — null until a session is established or restored. Screens should treat a null
   * token as "not ready yet" rather than assuming isAuthenticated implies a non-null token. */
  token: string | null;
  /** `identifier` accepts either username or email — one combined field, not two. */
  login: (identifier: string, password: string) => Promise<LoginResult>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Reads the JWT `exp` claim without verifying the signature (the server does
// that on /admin/auth/me); only used to avoid restoring a dead session.
export function isTokenExpired(token: string, nowMs: number = Date.now()): boolean {
  try {
    const payload = token.split(".")[1];
    if (!payload) return false;
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof json.exp === "number" && json.exp * 1000 <= nowMs;
  } catch {
    return false;
  }
}

function extractErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && typeof (body as Record<string, unknown>).message === "string") {
    return (body as { message: string }).message;
  }
  return fallback;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [admin, setAdmin] = useState<AdminIdentity | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isRestoringSession, setIsRestoringSession] = useState(true);

  useEffect(() => {
    const storedToken = sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (storedToken && isTokenExpired(storedToken)) {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      setIsRestoringSession(false);
      return;
    }
    if (!storedToken) {
      setIsRestoringSession(false);
      return;
    }
    apiFetch("/api/admin/auth/me", { token: storedToken })
      .then(async (res) => {
        if (!res.ok) throw new Error("session_invalid");
        const data = await res.json();
        setAdmin(data.admin);
        setToken(storedToken);
      })
      .catch(() => {
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      })
      .finally(() => setIsRestoringSession(false));
  }, []);

  const login = useCallback(async (identifier: string, password: string): Promise<LoginResult> => {
    try {
      const res = await apiFetch("/api/admin/auth/login", { method: "POST", body: { identifier, password } });
      const data = await res.json();
      if (!res.ok) {
        return { ok: false, error: extractErrorMessage(data, "Invalid username/email or password.") };
      }
      sessionStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      setAdmin(data.admin);
      setToken(data.token);
      return { ok: true };
    } catch {
      return { ok: false, error: "Couldn't reach the server. Check your connection and try again." };
    }
  }, []);

  const logout = useCallback(() => {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    setAdmin(null);
    setToken(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ isAuthenticated: admin !== null, isRestoringSession, admin, token, login, logout }),
    [admin, isRestoringSession, token, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
