// Screen 14 — Admin login. See design.md pattern notes: neutral non-accent CTA (this surface is
// deliberately visually distinct from the Mini App's accent-driven consumer UI), plain lock icon,
// inline validation (danger-colored text below the field, not a blocking disabled state).
//
// Two modes, decided by GET /admin/auth/status on mount:
//  - no admin exists yet anywhere -> first-login "create your admin account" form (username,
//    optional email, password) posting to POST /admin/auth/setup. That endpoint refuses once
//    any admin exists, so it can only ever create the first one. Email is optional -- login
//    already supports username-only via the combined identifier field, and there's no
//    email-based flow (password reset, notifications) that depends on it existing.
//  - an admin already exists -> normal sign-in form with a single combined identifier field that
//    accepts either username or email (design decision, not two separate inputs).
import { useEffect, useState, type FormEvent, type ReactNode, type CSSProperties } from "react";
import { IconLock } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import { apiFetch } from "@/lib/api";

type StatusCheck = { state: "checking" } | { state: "ready"; hasAdmin: boolean } | { state: "error" };

export function Login() {
  const [status, setStatus] = useState<StatusCheck>({ state: "checking" });

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/admin/auth/status")
      .then(async (res) => {
        if (!res.ok) throw new Error("status_check_failed");
        const data = await res.json();
        if (!cancelled) setStatus({ state: "ready", hasAdmin: Boolean(data.hasAdmin) });
      })
      .catch(() => {
        if (!cancelled) setStatus({ state: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Shell>
      {status.state === "checking" && <p style={mutedTextStyle}>Loading…</p>}
      {status.state === "error" && (
        <p style={{ fontSize: 13, color: "var(--danger)", margin: 0, textAlign: "center" }}>
          Couldn't reach the server. Check your connection and reload.
        </p>
      )}
      {status.state === "ready" && (status.hasAdmin ? <SignInForm /> : <SetupForm />)}
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div style={{ minHeight: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div
        style={{
          width: "100%",
          maxWidth: 360,
          background: "var(--surface-2)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-card)",
          padding: 28,
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        {children}
      </div>
    </div>
  );
}

function Header({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
      <div
        style={{
          width: 40,
          height: 40,
          borderRadius: "50%",
          background: "var(--surface-1)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <IconLock size={20} stroke={1.75} color="var(--text-secondary)" />
      </div>
      <h1 style={{ fontSize: 17, fontWeight: 500, margin: 0 }}>{title}</h1>
      <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0, textAlign: "center" }}>{subtitle}</p>
    </div>
  );
}

function SignInForm() {
  const { login } = useAuth();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError("Enter your username/email and password.");
      return;
    }
    setSubmitting(true);
    const result = await login(identifier.trim(), password);
    setSubmitting(false);
    setError(result.ok ? null : result.error);
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Header title="Admin sign in" subtitle="Separate from Telegram login — for platform administrators only." />

      <Field label="Username or email">
        <input
          type="text"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          autoComplete="username"
          style={inputStyle}
        />
      </Field>

      <Field label="Password">
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          style={inputStyle}
        />
      </Field>

      {error && <p style={{ fontSize: 13, color: "var(--danger)", margin: 0 }}>{error}</p>}

      <button type="submit" disabled={submitting} style={buttonStyle}>
        {submitting ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

function SetupForm() {
  const { login } = useAuth();
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!username.trim()) {
      setError("Username is required.");
      return;
    }
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Enter a valid email or leave it blank.");
      return;
    }
    if (password.length < 12) {
      setError("Password must be at least 12 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords don't match.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch("/api/admin/auth/setup", { method: "POST", body: { username: username.trim(), email: email.trim(), password } });
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data?.message === "string" ? data.message : "Couldn't create the account.");
        setSubmitting(false);
        return;
      }
      // Setup succeeds with the same credentials just chosen — sign straight in rather than
      // bouncing to a sign-in form asking for what was just typed a moment ago.
      const loginResult = await login(username, password);
      if (!loginResult.ok) {
        setError(loginResult.error);
      }
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    }
    setSubmitting(false);
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Header title="Create admin account" subtitle="No admin account exists yet — set one up to sign in." />

      <Field label="Username">
        <input
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          style={inputStyle}
        />
      </Field>

      <Field label="Email (optional)">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          style={inputStyle}
        />
      </Field>

      <Field label="Password">
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          style={inputStyle}
        />
      </Field>

      <Field label="Confirm password">
        <input
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
          style={inputStyle}
        />
      </Field>

      {error && <p style={{ fontSize: 13, color: "var(--danger)", margin: 0 }}>{error}</p>}

      <button type="submit" disabled={submitting} style={buttonStyle}>
        {submitting ? "Creating…" : "Create account & sign in"}
      </button>
    </form>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>{label}</span>
      {children}
    </label>
  );
}

const inputStyle: CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "10px 12px",
  fontSize: 14,
  background: "var(--surface-2)",
  color: "var(--text-primary)",
};

const buttonStyle: CSSProperties = {
  marginTop: 4,
  background: "var(--text-primary)",
  color: "var(--surface-1)",
  border: "none",
  borderRadius: "var(--radius-sm)",
  padding: "12px 0",
  fontSize: 14,
  fontWeight: 500,
};

const mutedTextStyle: CSSProperties = {
  fontSize: 13,
  color: "var(--text-muted)",
  margin: 0,
  textAlign: "center",
};
