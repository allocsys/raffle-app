// Admin Panel auth — deliberately independent of Telegram `initData` auth used by the Mini App
// (see plan.md "Admin Panel" section: "admin access shouldn't ride on a Telegram identity").
// Scaffold only: no real backend/password hashing/session token yet (plan.md Open Questions still
// lists "login/password auth mechanism (hashing, session handling, MFA?)" as undecided) — this
// simulates a session in memory so the rest of the panel can be built and reviewed end-to-end.
// Any non-empty email + password of at least 6 characters "succeeds" for now.
import { createContext, useContext, useState, type ReactNode } from "react";

interface AuthContextValue {
  isAuthenticated: boolean;
  adminEmail: string | null;
  login: (email: string, password: string) => { ok: true } | { ok: false; error: string };
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [adminEmail, setAdminEmail] = useState<string | null>(null);

  function login(email: string, password: string): { ok: true } | { ok: false; error: string } {
    if (!email.trim() || !email.includes("@")) {
      return { ok: false, error: "Enter a valid email address." };
    }
    if (password.length < 6) {
      return { ok: false, error: "Password must be at least 6 characters." };
    }
    // TODO: real credential check against apps/bot-api once it exists.
    setAdminEmail(email.trim());
    return { ok: true };
  }

  function logout() {
    setAdminEmail(null);
  }

  return (
    <AuthContext.Provider value={{ isAuthenticated: adminEmail !== null, adminEmail, login, logout }}>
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
