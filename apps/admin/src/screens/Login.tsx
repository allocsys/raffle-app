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
import { IconEye, IconEyeOff, IconRefresh, IconTicket } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import { apiErrorMessage, apiFetch } from "@/lib/api";

type StatusCheck = { state: "checking" } | { state: "ready"; hasAdmin: boolean; requiresSetupSecret: boolean } | { state: "error" };

export function Login() {
  const [status, setStatus] = useState<StatusCheck>({ state: "checking" });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    setStatus({ state: "checking" });
    let cancelled = false;
    apiFetch("/api/admin/auth/status")
      .then(async (res) => {
        if (!res.ok) throw new Error("status_check_failed");
        const data = await res.json();
        if (!cancelled) setStatus({ state: "ready", hasAdmin: Boolean(data.hasAdmin), requiresSetupSecret: Boolean(data.requiresSetupSecret) });
      })
      .catch(() => {
        if (!cancelled) setStatus({ state: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  return (
    <Shell>
      {status.state === "checking" && (
        <div role="status" aria-label="Checking server" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="skeleton" style={{ height: 44 }} />
          <div className="skeleton" style={{ height: 44 }} />
          <div className="skeleton" style={{ height: 44 }} />
        </div>
      )}
      {status.state === "error" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "center" }}>
          <p className="alert-error" role="alert" style={{ margin: 0, textAlign: "center" }}>
            Couldn't reach the server. Check your connection and try again.
          </p>
          <button className="btn" onClick={() => setNonce((n) => n + 1)}>
            <IconRefresh size={16} /> Retry
          </button>
        </div>
      )}
      {status.state === "ready" && (status.hasAdmin ? <SignInForm /> : <SetupForm requiresSetupSecret={status.requiresSetupSecret} />)}
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div style={{ minHeight: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div
        className="card hero-card screen-enter"
        style={{
          width: "100%",
          maxWidth: 400,
          padding: 30,
          display: "flex",
          flexDirection: "column",
          gap: 18,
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
      <div className="brand-mark" style={{ width: 52, height: 52, borderRadius: 15 }} aria-hidden="true">
        <IconTicket size={28} stroke={2} />
      </div>
      <h1 style={{ fontSize: 21, fontWeight: 700, margin: 0 }}>{title}</h1>
      <p style={{ fontSize: 13.5, color: "var(--text-secondary)", margin: 0, textAlign: "center", lineHeight: 1.55 }}>{subtitle}</p>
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

      <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="current-password" />

      {error && <p className="alert-error" role="alert" style={{ margin: 0 }}>{error}</p>}

      <button type="submit" disabled={submitting} className="btn btn-gold" style={{ width: "100%", padding: "13px 0", fontSize: 14.5, marginTop: 4 }}>
        {submitting ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

function SetupForm({ requiresSetupSecret }: { requiresSetupSecret: boolean }) {
  const { login } = useAuth();
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [setupSecret, setSetupSecret] = useState("");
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
    if (requiresSetupSecret && !setupSecret.trim()) {
      setError("Setup secret is required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch("/api/admin/auth/setup", { method: "POST", body: { username: username.trim(), email: email.trim(), password, setupSecret: setupSecret.trim() } });
      const data = await res.json();
      if (!res.ok) {
        setError(apiErrorMessage(data, "Couldn't create the account.", res.status, res.headers));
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

      {requiresSetupSecret && (
        <PasswordField label="Setup secret" value={setupSecret} onChange={setSetupSecret} autoComplete="off" />
      )}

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

      <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="new-password" />

      <PasswordField label="Confirm password" value={confirmPassword} onChange={setConfirmPassword} autoComplete="new-password" />

      {error && <p className="alert-error" role="alert" style={{ margin: 0 }}>{error}</p>}

      <button type="submit" disabled={submitting} className="btn btn-gold" style={{ width: "100%", padding: "13px 0", fontSize: 14.5, marginTop: 4 }}>
        {submitting ? "Creating…" : "Create account & sign in"}
      </button>
    </form>
  );
}

function PasswordField({
  label, value, onChange, autoComplete,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <Field label={label}>
      <span style={{ position: "relative", display: "block" }}>
        <input
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          style={{ ...inputStyle, paddingInlineEnd: 48 }}
        />
        <button
          type="button"
          className="icon-btn"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onClick={() => setVisible((v) => !v)}
          style={{ position: "absolute", insetInlineEnd: 2, top: "50%", transform: "translateY(-50%)" }}
        >
          {visible ? <IconEyeOff size={18} /> : <IconEye size={18} />}
        </button>
      </span>
    </Field>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}

const inputStyle: CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "11px 13px",
  minHeight: 44,
  width: "100%",
  fontSize: 14,
  background: "var(--surface-2)",
  color: "var(--text-primary)",
};


