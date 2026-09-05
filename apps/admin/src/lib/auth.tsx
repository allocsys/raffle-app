// Admin Panel auth — deliberately independent of Telegram `initData` auth used by the Mini App
// (see plan.md "Admin Panel" section: "admin access shouldn't ride on a Telegram identity").
// Talks to the real backend now (apps/backend/src/api/routes/adminAuth.ts) instead of the old
// in-memory mock. Session is a JWT (apps/backend/src/lib/auth/adminJwt.ts) kept in localStorage
// so a page reload doesn't force a fresh login; a stored token is re-validated against
// GET /admin/auth/me on mount rather than trusted blindly, since it could be expired or revoked.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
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
    const storedToken = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!storedToken) {
      setIsRestoringSession(false);
      return;
    }
    apiFetch("/admin/auth/me", { token: storedToken })
      .then(async (res) => {
        if (!res.ok) throw new Error("session_invalid");
        const data = await res.json();
        setAdmin(data.admin);
        setToken(storedToken);
      })
      .catch(() => {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
      })
      .finally(() => setIsRestoringSession(false));
  }, []);

  async function login(identifier: string, password: string): Promise<LoginResult> {
    try {
      const res = await apiFetch("/admin/auth/login", { method: "POST", body: { identifier, password } });
      const data = await res.json();
      if (!res.ok) {
        return { ok: false, error: extractErrorMessage(data, "Invalid username/email or password.") };
      }
      localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      setAdmin(data.admin);
      setToken(data.token);
      return { ok: true };
    } catch {
      return { ok: false, error: "Couldn't reach the server. Check your connection and try again." };
    }
  }

  function logout() {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setAdmin(null);
    setToken(null);
  }

  return (
    <AuthContext.Provider
      value={{ isAuthenticated: admin !== null, isRestoringSession, admin, token, login, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
