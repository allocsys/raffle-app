// Screen 18 — Admin Settings tab (platform-wide config). Distinct component from
// apps/miniapp/src/screens/Settings.tsx (the consumer profile/language screen) — same filename,
// different app, no relation. See design.md pattern notes: two stacked surface-1 cards ("Exchange
// rate" and "New listing defaults"), each with a 13px text-secondary section label above (matching
// wallet's section-label pattern); exchange rate card has inline currency labels either side of
// the input plus a muted last-updated-by/when caption stating the rate is manual, not live-fed;
// new-listing-defaults card is a 2-col ticket-price/margin grid with a caption clarifying it only
// seeds new listings; single full-width save button, inline validation (danger text below field)
// rather than a blocking disabled state.
import { useState } from "react";
import { MOCK_SETTINGS, type PlatformSettings } from "@/lib/mockData";

export function Settings() {
  const [settings, setSettings] = useState<PlatformSettings>(MOCK_SETTINGS);
  const [rateInput, setRateInput] = useState(String(MOCK_SETTINGS.usdToTomanRate));
  const [ticketPriceInput, setTicketPriceInput] = useState(String(MOCK_SETTINGS.defaultTicketPriceUsd));
  const [marginInput, setMarginInput] = useState(String(MOCK_SETTINGS.defaultMarginPct));
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const rate = Number(rateInput);
    const ticketPrice = Number(ticketPriceInput);
    const margin = Number(marginInput);

    if (!rate || rate <= 0) {
      setError("Exchange rate must be a positive number.");
      return;
    }
    if (!ticketPrice || ticketPrice <= 0) {
      setError("Default ticket price must be a positive number.");
      return;
    }
    if (margin < 0) {
      setError("Default margin can't be negative.");
      return;
    }

    setError(null);
    // TODO: persist to apps/backend once it exists — this only updates in-memory mock state.
    const now = new Date();
    const updatedAt = now.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    setSettings({
      usdToTomanRate: rate,
      rateUpdatedBy: settings.rateUpdatedBy,
      rateUpdatedAt: updatedAt,
      defaultTicketPriceUsd: ticketPrice,
      defaultMarginPct: margin,
    });
    setSavedNote("Saved.");
    setTimeout(() => setSavedNote(null), 2500);
  }

  return (
    <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 560 }}>
      <section>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 8px" }}>Exchange rate</p>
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
            Last updated by {settings.rateUpdatedBy} on {settings.rateUpdatedAt}. This is a manual
            rate — it is not fed live from any exchange.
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
        style={{
          background: "var(--text-primary)",
          color: "#fff",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "12px 0",
          fontSize: 14,
          fontWeight: 500,
          width: "100%",
        }}
      >
        Save settings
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
