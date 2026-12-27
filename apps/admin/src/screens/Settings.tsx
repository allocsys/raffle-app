// Screen 18 — Admin Settings tab (platform-wide config). Distinct component from
// apps/miniapp/src/screens/Settings.tsx (the consumer profile/language screen) — same filename,
// different app, no relation. See design.md pattern notes: two stacked surface-1 cards ("Exchange
// rate" and "New listing defaults"), each with a 13px text-secondary section label above (matching
// wallet's section-label pattern); exchange rate card has inline currency labels either side of
// the input plus a muted last-updated-by/when caption stating the rate is manual, not live-fed;
// new-listing-defaults card is a 2-col ticket-price/margin grid with a caption clarifying it only
// seeds new listings; single full-width save button, inline validation (danger text below field)
// rather than a blocking disabled state.
//
// Backed by GET/PUT /admin/settings. Response contract: usdToTomanRate,
// defaultTicketPriceUsd, defaultMarginPct as a whole percent, updatedBy/updatedAt.
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";

interface SettingsApiShape {
  usdToTomanRate: number;
  defaultTicketPriceUsd: number;
  defaultMarginPct: number;
  starsToUsdRate: number;
  updatedBy: string | null;
  updatedAt: string; // ISO
}

function formatUpdatedAt(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function extractMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && typeof (body as Record<string, unknown>).message === "string") {
    return (body as { message: string }).message;
  }
  return fallback;
}

export function Settings() {
  const { token } = useAuth();

  const [settings, setSettings] = useState<SettingsApiShape | null>(null);
  const [rateInput, setRateInput] = useState("");
  const [ticketPriceInput, setTicketPriceInput] = useState("");
  const [marginInput, setMarginInput] = useState("");
  const [starsRateInput, setStarsRateInput] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!token) return; // still restoring the session — the effect re-runs once it's ready
    let cancelled = false;

    apiFetch("/api/admin/settings", { token })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(extractMessage(data, "Couldn't load settings."));
        if (cancelled) return;
        const loaded = data.settings as SettingsApiShape;
        setSettings(loaded);
        setRateInput(String(loaded.usdToTomanRate));
        setTicketPriceInput(String(loaded.defaultTicketPriceUsd));
        setMarginInput(String(loaded.defaultMarginPct));
        setStarsRateInput(String(loaded.starsToUsdRate));
      })
      .catch((err: Error) => {
        if (!cancelled) setLoadError(err.message || "Couldn't reach the server.");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const rate = Number(rateInput);
    const ticketPrice = Number(ticketPriceInput);
    const margin = Number(marginInput);
    const starsRate = Number(starsRateInput);

    if (!Number.isFinite(rate) || rate <= 0 || rate > 100_000_000) {
      setError("Exchange rate must be between 0 and 100,000,000.");
      return;
    }
    if (!Number.isFinite(ticketPrice) || ticketPrice < 0.01 || ticketPrice > 10_000) {
      setError("Default ticket price must be between $0.01 and $10,000.");
      return;
    }
    if (!Number.isFinite(margin) || margin < 0 || margin > 200) {
      setError("Default margin must be between 0% and 200%.");
      return;
    }
    if (!Number.isFinite(starsRate) || starsRate <= 0 || starsRate > 1) {
      setError("Stars-to-USD rate must be between 0 and 1.");
      return;
    }
    if (!token) {
      setError("Session not ready yet — try again in a moment.");
      return;
    }

    setError(null);
    setIsSaving(true);
    try {
      const res = await apiFetch("/api/admin/settings", {
        method: "PUT",
        token,
        body: {
          usdToTomanRate: rate,
          defaultTicketPriceUsd: ticketPrice,
          defaultMarginPct: margin,
          starsToUsdRate: starsRate,
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(extractMessage(data, "Couldn't save settings."));
        return;
      }
      setSettings(data.settings as SettingsApiShape);
      setSavedNote("Saved.");
      setTimeout(() => setSavedNote(null), 2500);
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setIsSaving(false);
    }
  }

  if (isLoading) {
    return <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>Loading settings…</p>;
  }

  if (loadError || !settings) {
    return <p style={{ fontSize: 13, color: "var(--danger)" }}>{loadError ?? "Couldn't load settings."}</p>;
  }

  return (
    <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 560 }}>
      <section>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 8px" }}>Exchange rate (toman per USD)</p>
        <div
          style={{
            background: "var(--surface-1)",
            borderRadius: "var(--radius-card)",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>1 USD =</span>
            <input
              type="number"
              min="0"
              step="1"
              value={rateInput}
              onChange={(e) => setRateInput(e.target.value)}
              style={{ ...inputStyle, flex: 1 }}
            />
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>toman</span>
          </div>
          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: 0 }}>
            {settings.updatedBy ? (
              <>
                Last updated by {settings.updatedBy} on {formatUpdatedAt(settings.updatedAt)}.
              </>
            ) : (
              <>Not yet updated by an admin — showing the seeded default.</>
            )}{" "}
            This is a manual rate — it is not fed live from any exchange. Toman top-ups and
            withdrawals lock this rate at submission (convert-at-deposit): changing it only
            affects new requests, never ones already submitted.
            {Number(rateInput) > 0 && (
              <>
                {" "}
                At this rate 1 USD = {Number(rateInput).toLocaleString("en-US")} toman.
              </>
            )}
          </p>
        </div>
      </section>

      <section>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 8px" }}>Telegram Stars rate</p>
        <div
          style={{
            background: "var(--surface-1)",
            borderRadius: "var(--radius-card)",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>1 Star =</span>
            <input
              type="number"
              min="0"
              step="0.000001"
              value={starsRateInput}
              onChange={(e) => setStarsRateInput(e.target.value)}
              style={{ ...inputStyle, flex: 1 }}
            />
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>USD</span>
          </div>
          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: 0 }}>
            Telegram doesn't publish an official USD-per-Star rate (it varies by region/platform
            cut) -- this is a manual figure used to credit wallet balances when a Stars top-up is
            confirmed.
          </p>
        </div>
      </section>

      <section>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 8px" }}>New listing defaults</p>
        <div
          style={{
            background: "var(--surface-1)",
            borderRadius: "var(--radius-card)",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Field label="Default ticket price (USD)">
              <input
                type="number"
                min="0"
                step="0.01"
                value={ticketPriceInput}
                onChange={(e) => setTicketPriceInput(e.target.value)}
                style={inputStyle}
              />
            </Field>
            <Field label="Default margin (%)">
              <input
                type="number"
                min="0"
                step="1"
                value={marginInput}
                onChange={(e) => setMarginInput(e.target.value)}
                style={inputStyle}
              />
            </Field>
          </div>
          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: 0 }}>
            These only seed new listings going forward — existing listings keep whatever they were
            created with, and any listing can already override these at creation.
          </p>
        </div>
      </section>

      {error && <p style={{ fontSize: 13, color: "var(--danger)", margin: 0 }}>{error}</p>}
      {savedNote && <p style={{ fontSize: 13, color: "var(--text-success)", margin: 0 }}>{savedNote}</p>}

      <button
        type="submit"
        disabled={isSaving}
        style={{
          background: "var(--text-primary)",
          color: "var(--surface-1)",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "12px 0",
          fontSize: 14,
          fontWeight: 500,
          width: "100%",
          opacity: isSaving ? 0.7 : 1,
        }}
      >
        {isSaving ? "Saving…" : "Save settings"}
      </button>
    </form>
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
  width: "100%",
};
