// Screen 14 — Admin login. See design.md pattern notes: neutral non-accent CTA (this surface is
// deliberately visually distinct from the Mini App's accent-driven consumer UI), plain lock icon,
// inline validation (danger-colored text below the field, not a blocking disabled state).
import { useState, type FormEvent } from "react";
import { IconLock } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";

export function Login() {
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const result = login(email, password);
    if (!result.ok) {
      setError(result.error);
    } else {
      setError(null);
    }
  }

  return (
    <div
      style={{
        minHeight: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <form
        onSubmit={handleSubmit}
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
          <h1 style={{ fontSize: 17, fontWeight: 500, margin: 0 }}>Admin sign in</h1>
          <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0, textAlign: "center" }}>
            Separate from Telegram login — for platform administrators only.
          </p>
        </div>

        <Field label="Email">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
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

        <button
          type="submit"
          style={{
            marginTop: 4,
            background: "var(--text-primary)",
            color: "#fff",
            border: "none",
            borderRadius: "var(--radius-sm)",
            padding: "12px 0",
            fontSize: 14,
            fontWeight: 500,
          }}
        >
          Sign in
        </button>
      </form>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>{label}</span>
      {children}
    </label>
  );
}

const inputStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "10px 12px",
  fontSize: 14,
  background: "var(--surface-2)",
  color: "var(--text-primary)",
};
