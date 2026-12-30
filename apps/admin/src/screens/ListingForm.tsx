// Screen 15 — Listing create/edit form. See design.md pattern notes: title/description/photos,
// per-item economics fields (ticket price, margin %, ticket count derived-but-overridable),
// read-only computed reroll threshold, non-blocking guardrail warning for risky overrides, and a
// toman-equivalent display.
//
// DESIGN DEVIATION (resolved): design.md's screen 15 bullet literally lists an "admin-editable
// USD→toman rate field" living on THIS form. That conflicts with screen 18 ("Admin settings"),
// which is the platform's single source of truth for the USD→toman rate (a rate typed here would
// either silently diverge from Settings, or silently overwrite the platform rate from a
// create/edit form — neither reads as intentional). This implementation keeps the toman line
// here READ-ONLY. It previously computed that line (plus the default margin/ticket-price seed
// values below) from a static mock constant that never reflected a real admin's
// saved rate -- an admin changing the rate in Settings would see this form keep showing the old
// number indefinitely. Fixed: this form now fetches the real /admin/settings row on mount (same
// endpoint Settings.tsx uses) and uses it for the toman preview and the create-mode defaults.
//
// Backed by apps/backend/src/api/routes/adminItems.ts (POST/PUT /admin/items) as of this screen's
// real-backend wiring. Unlike Settings.tsx's fully-computed diff, this form now needs fields the
// old mock Listing type never had — description, image URL, and an end date/time — because items
// has NOT NULL columns (ends_at) with no default that a real create can't skip (see
// migrations/0001_init.sql). ticketsSold/status/rerollThreshold stay server-derived/read-only, not
// collected here at all.
import { useEffect, useRef, useState } from "react";
import { IconAlertTriangle, IconPhoto } from "@tabler/icons-react";
import { deriveTicketCount, isValidSlug, parseTagsInput, rerollRequiredTickets, validateListingInput, type Listing } from "@/lib/listings";
import { rerollThresholdPct, createListing, updateListing, type ListingInput } from "@/lib/itemsApi";
import { useAuth } from "@/lib/auth";
import { apiFetch } from "@/lib/api";

// Sane synchronous fallbacks used only until the real /admin/settings fetch below resolves (or if
// it fails) -- NOT a reintroduction of the old MOCK_SETTINGS pattern, just a placeholder so the
// form's initial render has something to show instead of blank/NaN inputs for a brief moment.
const FALLBACK_DEFAULT_MARGIN_PCT = 15;
const FALLBACK_DEFAULT_TICKET_PRICE_USD = 1;

// Shape of GET /admin/settings's response (apps/backend/src/api/routes/adminSettings.ts) --
// mirrors Settings.tsx's SettingsApiShape, trimmed to the fields this form actually needs.
interface PlatformSettings {
  usdToTomanRate: number;
  defaultTicketPriceUsd: number;
  defaultMarginPct: number;
}

interface ListingFormProps {
  listing: Listing | null; // null = create mode
  onSaved: () => void; // called after a successful create/update so the parent can refetch + close
  onCancel: () => void;
}

// Below this margin, refunds/rerolls trigger before most buyers would expect — worth a nudge,
// not a block. Not a plan.md-specified number, just a sane non-blocking guardrail floor.
const LOW_MARGIN_WARNING_THRESHOLD = 5;

// <input type="datetime-local"> needs "yyyy-MM-ddTHH:mm" in LOCAL time, not the ISO/UTC string
// the API returns/expects — these two convert at the form's edges so the rest of the component
// only ever deals with one representation or the other, never both at once.
function isoToDatetimeLocal(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function datetimeLocalToIso(value: string): string | null {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// The input only holds minutes. An untouched time goes back exactly as stored,
// or the backend reads the dropped seconds as shortening a sold listing.
function keepOriginalTime(value: string, original?: string | null): string | null {
  if (original && value === isoToDatetimeLocal(original)) return new Date(original).toISOString();
  return datetimeLocalToIso(value);
}

export function ListingForm({ listing, onSaved, onCancel }: ListingFormProps) {
  const { token } = useAuth();
  const isEditMode = listing !== null;

  // Real platform settings, fetched below. null until the request resolves (or forever, if it
  // fails) -- every read of this falls back to the FALLBACK_* constants above rather than
  // assuming it's populated.
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings | null>(null);
  // Guards the create-mode default-seeding effect below so it only ever overwrites the
  // margin/ticket-price fields once, the first time real settings arrive -- not on every
  // re-render, and not clobbering an edit the admin already made in the meantime.
  const appliedDefaultsRef = useRef(false);

  useEffect(() => {
    if (!token) return; // still restoring the session -- re-runs once it's ready
    let cancelled = false;
    apiFetch("/api/admin/settings", { token, cacheTtlMs: 30_000 })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok || cancelled || !data?.settings) return;
        setPlatformSettings(data.settings as PlatformSettings);
      })
      .catch(() => {
        // Non-fatal: the toman preview keeps showing "—" and the defaults stay at the
        // FALLBACK_* constants above. The form is still fully usable either way.
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const [title, setTitle] = useState(listing?.title ?? "");
  const [description, setDescription] = useState(listing?.description ?? "");
  const [imageUrl, setImageUrl] = useState(listing?.imageUrl ?? "");
  const [valueUsd, setValueUsd] = useState(String(listing?.valueUsd ?? ""));
  const [marginPct, setMarginPct] = useState(String(listing?.marginPct ?? FALLBACK_DEFAULT_MARGIN_PCT));
  const [ticketPriceUsd, setTicketPriceUsd] = useState(
    String(listing?.ticketPriceUsd ?? FALLBACK_DEFAULT_TICKET_PRICE_USD),
  );

  // Once the real settings load, seed the still-untouched create-mode defaults from them instead
  // of the FALLBACK_* constants. Skipped entirely in edit mode (an existing listing's own saved
  // values always win) and only ever runs once per mount.
  useEffect(() => {
    if (isEditMode || !platformSettings || appliedDefaultsRef.current) return;
    appliedDefaultsRef.current = true;
    setMarginPct(String(platformSettings.defaultMarginPct));
    setTicketPriceUsd(String(platformSettings.defaultTicketPriceUsd));
  }, [isEditMode, platformSettings]);
  const [ticketCountOverride, setTicketCountOverride] = useState<string | null>(
    listing ? String(listing.ticketCount) : null,
  );
  const [endsAt, setEndsAt] = useState(listing ? isoToDatetimeLocal(listing.endsAt) : "");
  const [category, setCategory] = useState(listing?.category ?? "");
  const [tagsInput, setTagsInput] = useState((listing?.tags ?? []).join(", "));
  const [isFeatured, setIsFeatured] = useState(Boolean(listing?.isFeatured));
  const [startsAt, setStartsAt] = useState(listing?.startsAt ? isoToDatetimeLocal(listing.startsAt) : "");
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [imageError, setImageError] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const valueNum = Number(valueUsd) || 0;
  const marginNum = Number(marginPct) || 0;
  const ticketPriceNum = Number(ticketPriceUsd) || 0;
  const derivedTicketCount = deriveTicketCount(valueNum, marginNum, ticketPriceNum);
  const effectiveTicketCount = ticketCountOverride !== null ? Number(ticketCountOverride) || 0 : derivedTicketCount;
  const rerollThreshold = rerollThresholdPct(marginNum);
  const tomanEquivalent = platformSettings ? Math.round(valueNum * platformSettings.usdToTomanRate) : null;

  const isOverridden = ticketCountOverride !== null && Number(ticketCountOverride) !== derivedTicketCount;
  // Audit: admins could rewrite value/price/margin/count/end-time after tickets
  // sold, changing refunds/payouts owed to existing buyers. Freeze economics
  // once anything has sold (or the listing ended); title/description/image
  // stay editable. The backend must enforce the same freeze.
  const economicsFrozen = isEditMode && (listing.ticketsSold > 0 || listing.status === "ended");
  const requiredTickets = rerollRequiredTickets(valueNum, ticketPriceNum);
  const showLowMarginWarning = marginNum <= LOW_MARGIN_WARNING_THRESHOLD;
  const showOverrideWarning = isOverridden && effectiveTicketCount < derivedTicketCount;

  const createAttempt = useRef<{ payload: string; key: string } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const endsAtIso = endsAt ? keepOriginalTime(endsAt, listing?.endsAt) : null;
    const validationError = validateListingInput({
      title,
      description,
      imageUrl: imageUrl.trim() || null,
      valueUsd: valueNum,
      marginPct: marginNum,
      ticketPriceUsd: ticketPriceNum,
      ticketCount: effectiveTicketCount,
      endsAtIso,
      ticketsSold: listing?.ticketsSold ?? 0,
      isEditMode,
      economicsFrozen,
    });
    if (validationError) {
      setError(validationError);
      return;
    }
    if (category.trim() && !isValidSlug(category)) {
      setError("Category must be a slug (a-z, 0-9, -, _; max 64 characters).");
      return;
    }
    const tags = parseTagsInput(tagsInput);
    if (tags.some((t) => !isValidSlug(t))) {
      setError("Tags must be slugs (a-z, 0-9, -, _), separated by commas, max 10.");
      return;
    }
    const startsAtIso = startsAt ? keepOriginalTime(startsAt, listing?.startsAt) : null;
    if (startsAt && (!startsAtIso || startsAtIso >= (endsAtIso ?? ""))) {
      setError("Start time must be before the end time.");
      return;
    }
    if (!endsAtIso) return; // covered by validation; satisfies the type checker
    if (!token) {
      setError("Session not ready yet — try again in a moment.");
      return;
    }

    setError(null);
    setIsSaving(true);

    const input: ListingInput = {
      title: title.trim(),
      description,
      imageUrl: imageUrl.trim() || null,
      valueUsd: valueNum,
      marginPct: marginNum,
      ticketPriceUsd: ticketPriceNum,
      ticketCountOverride: isOverridden ? effectiveTicketCount : null,
      endsAt: endsAtIso,
      category: category.trim() ? category.trim().toLowerCase() : null,
      tags,
      isFeatured,
      startsAt: startsAtIso,
    };

    try {
      if (isEditMode) {
        await updateListing(token, listing.id, input);
      } else {
        // Same input, same key: a retry after a lost response returns the first item.
        const payload = JSON.stringify(input);
        if (createAttempt.current?.payload !== payload) {
          createAttempt.current = { payload, key: crypto.randomUUID() };
        }
        await createListing(token, input, createAttempt.current.key);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save listing.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="card"
      style={{
        padding: 26,
        display: "flex",
        flexDirection: "column",
        gap: 20,
        maxWidth: 720,
      }}
    >
      <div>
        <h1 className="page-title" style={{ fontSize: 23 }}>{isEditMode ? "Edit listing" : "New listing"}</h1>
        <p className="page-sub">
          {isEditMode ? "Update the prize, economics and discovery settings." : "Set the prize and economics — ticket count is derived for you."}
        </p>
      </div>
      <h2 className="section-title">Basics</h2>
      {economicsFrozen && (
        <WarningBanner text="Tickets have already sold (or this listing has ended), so value, margin, ticket price, ticket count, and end time are frozen to protect existing buyers. Title, description, and image can still be edited." />
      )}

      <Field
        label="Title"
        error={touched.title && !title.trim() ? "Title is required." : null}
        hint={`${title.length} characters`}
      >
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, title: true }))}
          aria-invalid={touched.title && !title.trim()}
          placeholder="e.g. iPhone 16 Pro"
          style={inputStyle}
        />
      </Field>

      <Field label="Description">
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          style={{ ...inputStyle, resize: "vertical", fontFamily: "inherit" }}
        />
      </Field>

      <Field
        label="Image URL (optional)"
        error={
          imageUrl.trim() && !imageUrl.trim().startsWith("https://")
            ? "Image URL must start with https://"
            : imageError
              ? "That image could not be loaded — check the URL."
              : null
        }
        hint="Photo upload isn't wired up yet — paste a hosted image URL for now."
      >
        <input
          value={imageUrl}
          onChange={(e) => {
            setImageUrl(e.target.value);
            setImageError(false);
          }}
          placeholder="https://…"
          inputMode="url"
          style={inputStyle}
        />
      </Field>
      <hr className="stub-divider" />
      <div
        aria-label="Image preview"
        style={{
          aspectRatio: "16 / 9",
          borderRadius: "var(--radius-card)",
          overflow: "hidden",
          border: "1px solid var(--border)",
          background: "var(--surface-1)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--text-muted)",
          marginTop: -8,
        }}
      >
        {imageUrl.trim().startsWith("https://") && !imageError ? (
          <img
            src={imageUrl.trim()}
            alt={title || "Listing preview"}
            onError={() => setImageError(true)}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
        ) : (
          <span style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, fontSize: 12 }}>
            <IconPhoto size={32} stroke={1.5} />
            {title.trim() || "Listing preview"}
          </span>
        )}
      </div>

      <h2 className="section-title">Economics</h2>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Item value (USD)" error={touched.value && valueNum <= 0 ? "Enter a value above $0." : null}>
          <input
            type="number"
            min="0"
            step="0.01"
            value={valueUsd}
            onBlur={() => setTouched((t) => ({ ...t, value: true }))}
            disabled={economicsFrozen}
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
            disabled={economicsFrozen}
            onChange={(e) => setMarginPct(e.target.value)}
            style={inputStyle}
          />
        </Field>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Ticket price (USD, fixed in toman)" error={touched.price && ticketPriceNum <= 0 ? "Enter a price above $0." : null}>
          <input
            type="number"
            min="0"
            step="0.01"
            value={ticketPriceUsd}
            onBlur={() => setTouched((t) => ({ ...t, price: true }))}
            disabled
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
            disabled={economicsFrozen}
            onChange={(e) => setTicketCountOverride(e.target.value)}
            style={inputStyle}
          />
        </Field>
      </div>
      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "-12px 0 0" }}>
        Derived from value × (1 + margin) ÷ ticket price: {derivedTicketCount.toLocaleString()} tickets. Overridable above.
      </p>

      <Field label="Ends at" error={touched.endsAt && !endsAt ? "Pick an end date and time." : null}>
        <input type="datetime-local" value={endsAt}
            disabled={economicsFrozen} onChange={(e) => setEndsAt(e.target.value)} style={inputStyle} />
      </Field>

      <h2 className="section-title">Schedule &amp; discovery</h2>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Starts at (optional)" hint="Leave blank to go live immediately.">
          <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} style={inputStyle} />
        </Field>
        <Field
          label="Category (optional)"
          error={category.trim() && !isValidSlug(category) ? "Use a slug: a-z, 0-9, -, _." : null}
          hint="e.g. phones, cars, cash"
        >
          <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="phones" style={inputStyle} />
        </Field>
      </div>
      <Field label="Tags (optional)" hint="Comma-separated slugs, max 10. e.g. iphone, apple, flagship">
        <input value={tagsInput} onChange={(e) => setTagsInput(e.target.value)} placeholder="iphone, apple" style={inputStyle} />
      </Field>
      <label
        style={{
          display: "flex", alignItems: "center", gap: 12, cursor: "pointer",
          border: "1px solid var(--border)", borderRadius: "var(--radius-sm)",
          padding: "12px 14px", minHeight: 52,
          background: isFeatured ? "var(--bg-accent)" : "var(--surface-2)",
        }}
      >
        <input
          type="checkbox"
          checked={isFeatured}
          onChange={(e) => setIsFeatured(e.target.checked)}
          style={{ width: 22, height: 22, accentColor: "var(--gold-bright)", flexShrink: 0 }}
        />
        <span>
          <strong style={{ fontSize: 14 }}>Featured listing</strong>
          <br />
          <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>Pinned at the top of the Mini App feed.</span>
        </span>
        {isFeatured && <span className="pill pill-gold" style={{ marginInlineStart: "auto" }}>Featured</span>}
      </label>

      {showOverrideWarning && (
        <WarningBanner text="Overridden ticket count is below the derived value — this reduces the item's revenue cushion." />
      )}
      {showLowMarginWarning && (
        <WarningBanner text={`Margin is ${marginNum}% — the reroll threshold at this margin is ${rerollThreshold}%, close to full sellout. Consider a higher margin if that's not intended.`} />
      )}

      <div
        style={{
          background: "var(--gradient-hero)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-sm)",
          padding: "14px 16px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <LabelValueRow
          label="Reroll threshold (read-only)"
          value={`${rerollThreshold}% · ${requiredTickets.toLocaleString()} tickets`}
        />
        <LabelValueRow
          label="Toman equivalent"
          value={valueNum > 0 && tomanEquivalent !== null ? `${tomanEquivalent.toLocaleString()} T` : "—"}
        />
        <p style={{ fontSize: 11, color: "var(--text-muted)", margin: 0 }}>
          {platformSettings
            ? `Computed from the platform USD→toman rate (${platformSettings.usdToTomanRate.toLocaleString()}).`
            : "Loading the platform USD→toman rate…"}{" "}
          Change the rate itself in Settings.
        </p>
      </div>

      {error && <p role="alert" style={{ fontSize: 13, color: "var(--danger)", margin: 0, border: "1px solid var(--danger)", borderRadius: "var(--radius-sm)", padding: "10px 12px" }}>{error}</p>}

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <button type="submit" disabled={isSaving} className="btn btn-gold" style={{ padding: "13px 26px", fontSize: 14.5 }}>
          {isSaving ? "Saving…" : isEditMode ? "Save changes" : "Create listing"}
        </button>
        <button type="button" onClick={onCancel} className="btn" style={{ padding: "13px 22px" }}>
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
        background: "var(--bg-danger)",
        border: "1px solid var(--danger)",
        borderRadius: "var(--radius-sm)",
        padding: "11px 13px",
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

function Field({
  label,
  error,
  hint,
  children,
}: {
  label: string;
  error?: string | null;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>{label}</span>
      {children}
      {error ? (
        <span role="alert" style={{ fontSize: 12, color: "var(--danger)" }}>{error}</span>
      ) : hint ? (
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{hint}</span>
      ) : null}
    </label>
  );
}

const inputStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "11px 13px",
  minHeight: 44,
  fontSize: 14,
  background: "var(--surface-2)",
  color: "var(--text-primary)",
  width: "100%",
};


