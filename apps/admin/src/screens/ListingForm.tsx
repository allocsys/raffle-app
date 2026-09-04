// Screen 15 — Listing create/edit form. See design.md pattern notes: title/description/photos,
// per-item economics fields (ticket price, margin %, ticket count derived-but-overridable),
// read-only computed reroll threshold, non-blocking guardrail warning for risky overrides, and a
// toman-equivalent display.
//
// DESIGN DEVIATION FLAGGED: design.md's screen 15 bullet literally lists an "admin-editable
// USD→toman rate field" living on THIS form. That conflicts with screen 18 ("Admin settings"),
// which is the platform's single source of truth for the USD→toman rate (a rate typed here would
// either silently diverge from Settings, or silently overwrite the platform rate from a
// create/edit form — neither reads as intentional). This implementation makes the toman line
// here READ-ONLY, computed from MOCK_SETTINGS.usdToTomanRate (the same value screen 18 edits),
// with a small note pointing to Settings for changing the rate. This is a judgment call, not
// confirmed with the user — worth flagging if it comes up.
import { useState } from "react";
import { IconAlertTriangle } from "@tabler/icons-react";
import {
  deriveTicketCount,
  rerollThresholdPct,
  MOCK_SETTINGS,
  type Listing,
} from "@/lib/mockData";

interface ListingFormProps {
  listing: Listing | null; // null = create mode
  onSave: (listing: Listing) => void;
  onCancel: () => void;
}

// Below this margin, refunds/rerolls trigger before most buyers would expect — worth a nudge,
// not a block. Not a plan.md-specified number, just a sane non-blocking guardrail floor.
const LOW_MARGIN_WARNING_THRESHOLD = 5;

export function ListingForm({ listing, onSave, onCancel }: ListingFormProps) {
  const isEditMode = listing !== null;

  const [title, setTitle] = useState(listing?.title ?? "");
  const [description, setDescription] = useState("");
  const [valueUsd, setValueUsd] = useState(String(listing?.valueUsd ?? ""));
  const [marginPct, setMarginPct] = useState(String(listing?.marginPct ?? MOCK_SETTINGS.defaultMarginPct));
  const [ticketPriceUsd, setTicketPriceUsd] = useState(
    String(listing?.ticketPriceUsd ?? MOCK_SETTINGS.defaultTicketPriceUsd),
  );
  const [ticketCountOverride, setTicketCountOverride] = useState<string | null>(
    listing ? String(listing.ticketCount) : null,
  );
  const [error, setError] = useState<string | null>(null);

  const valueNum = Number(valueUsd) || 0;
  const marginNum = Number(marginPct) || 0;
  const ticketPriceNum = Number(ticketPriceUsd) || 0;
  const derivedTicketCount = deriveTicketCount(valueNum, marginNum);
  const effectiveTicketCount = ticketCountOverride !== null ? Number(ticketCountOverride) || 0 : derivedTicketCount;
  const rerollThreshold = rerollThresholdPct(marginNum);
  const tomanEquivalent = Math.round(valueNum * MOCK_SETTINGS.usdToTomanRate);

  const isOverridden = ticketCountOverride !== null && Number(ticketCountOverride) !== derivedTicketCount;
  const showLowMarginWarning = marginNum <= LOW_MARGIN_WARNING_THRESHOLD;
  const showOverrideWarning = isOverridden && effectiveTicketCount < derivedTicketCount;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError("Title is required.");
      return;
    }
    if (valueNum <= 0) {
      setError("Item value must be greater than $0.");
      return;
    }
    if (ticketPriceNum <= 0) {
      setError("Ticket price must be greater than $0.");
      return;
    }
    setError(null);
    onSave({
      id: listing?.id ?? `l${Date.now()}`,
      title: title.trim(),
      valueUsd: valueNum,
      marginPct: marginNum,
      ticketPriceUsd: ticketPriceNum,
      ticketCount: effectiveTicketCount,
      ticketsSold: listing?.ticketsSold ?? 0,
      status: listing?.status ?? "active",
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      style={{
        background: "var(--surface-2)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-card)",
        padding: 24,
        display: "flex",
        flexDirection: "column",
        gap: 20,
        maxWidth: 560,
      }}
    >
      <h1 style={{ fontSize: 17, fontWeight: 500, margin: 0 }}>
        {isEditMode ? "Edit listing" : "New listing"}
      </h1>

      <Field label="Title">
        <input value={title} onChange={(e) => setTitle(e.target.value)} style={inputStyle} />
      </Field>

      <Field label="Description">
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          style={{ ...inputStyle, resize: "vertical", fontFamily: "inherit" }}
        />
      </Field>

      <div
        style={{
          border: "1px dashed var(--border)",
          borderRadius: "var(--radius-sm)",
          padding: "20px 16px",
          textAlign: "center",
          fontSize: 13,
          color: "var(--text-muted)",
        }}
      >
        Photo upload (not yet wired — apps/bot-api not scaffolded)
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Item value (USD)">
          <input
            type="number"
            min="0"
            step="0.01"
            value={valueUsd}
            onChange={(e) => setValueUsd(e.target.value)}
            style={inputStyle}
          />
        </Field>
        <Field label="Margin (%)">
          <input
            type="number"
            min="0"
            step="1"
            value={marginPct}
            onChange={(e) => setMarginPct(e.target.value)}
            style={inputStyle}
          />
        </Field>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Ticket price (USD)">
          <input
            type="number"
            min="0"
            step="0.01"
            value={ticketPriceUsd}
            onChange={(e) => setTicketPriceUsd(e.target.value)}
            style={inputStyle}
          />
        </Field>
        <Field label={`Ticket count${isOverridden ? " (overridden)" : ""}`}>
          <input
            type="number"
            min="1"
            step="1"
            value={effectiveTicketCount}
            onChange={(e) => setTicketCountOverride(e.target.value)}
            style={inputStyle}
          />
        </Field>
      </div>
      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "-12px 0 0" }}>
        Derived from value × (1 + margin): {derivedTicketCount.toLocaleString()} tickets. Overridable above.
      </p>

      {showOverrideWarning && (
        <WarningBanner text="Overridden ticket count is below the derived value — this reduces the item's revenue cushion." />
      )}
      {showLowMarginWarning && (
        <WarningBanner text={`Margin is ${marginNum}% — the reroll threshold at this margin is ${rerollThreshold}%, close to full sellout. Consider a higher margin if that's not intended.`} />
      )}

      <div
        style={{
          background: "var(--surface-1)",
          borderRadius: "var(--radius-sm)",
          padding: "12px 14px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <LabelValueRow label="Reroll threshold (read-only)" value={`${rerollThreshold}%`} />
        <LabelValueRow
          label="Toman equivalent"
          value={valueNum > 0 ? `${tomanEquivalent.toLocaleString()} T` : "—"}
        />
        <p style={{ fontSize: 11, color: "var(--text-muted)", margin: 0 }}>
          Computed from the platform USD→toman rate ({MOCK_SETTINGS.usdToTomanRate.toLocaleString()}).
          Change the rate itself in Settings.
        </p>
      </div>

      {error && <p style={{ fontSize: 13, color: "var(--danger)", margin: 0 }}>{error}</p>}

      <div style={{ display: "flex", gap: 12 }}>
        <button type="submit" style={primaryButtonStyle}>
          {isEditMode ? "Save changes" : "Create listing"}
        </button>
        <button type="button" onClick={onCancel} style={secondaryButtonStyle}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function WarningBanner({ text }: { text: string }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 8,
        alignItems: "flex-start",
        background: "var(--surface-1)",
        borderRadius: "var(--radius-sm)",
        padding: "10px 12px",
      }}
    >
      <IconAlertTriangle size={16} stroke={1.75} color="var(--danger)" style={{ flexShrink: 0, marginTop: 2 }} />
      <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0 }}>{text}</p>
    </div>
  );
}

function LabelValueRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
      <span style={{ color: "var(--text-muted)" }}>{label}</span>
      <span style={{ fontWeight: 500 }}>{value}</span>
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
  width: "100%",
};

const primaryButtonStyle: React.CSSProperties = {
  background: "var(--text-primary)",
  color: "#fff",
  border: "none",
  borderRadius: "var(--radius-sm)",
  padding: "12px 20px",
  fontSize: 14,
  fontWeight: 500,
};

const secondaryButtonStyle: React.CSSProperties = {
  background: "none",
  color: "var(--text-secondary)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "12px 20px",
  fontSize: 14,
  fontWeight: 500,
};
