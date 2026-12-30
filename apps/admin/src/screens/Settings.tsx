// Screen 18 — Admin Settings tab (platform-wide config). Distinct component from
// apps/miniapp/src/screens/Settings.tsx (the consumer profile/language screen) — same filename,
// different app, no relation. See design.md pattern notes: two stacked surface-1 cards ("Exchange
// rate" and "New listing defaults"), each with a 13px text-secondary section label above (matching
// wallet's section-label pattern); exchange rate card has inline currency labels either side of
// the input, an auto-update toggle and a muted last-updated/synced caption;
// new-listing-defaults card is a 2-col ticket-price/margin grid with a caption clarifying it only
// seeds new listings; single full-width save button, inline validation (danger text below field)
// rather than a blocking disabled state.
//
// Backed by GET/PUT /admin/settings. Response contract: usdToTomanRate,
// usdRateAuto, usdRateSyncedAt, defaultTicketPriceUsd, defaultMarginPct as a whole percent, updatedBy/updatedAt.
import { useEffect, useRef, useState } from "react";
import { IconCash, IconChartBar, IconHeadset, IconRefresh, IconSettings, IconStar, IconTicket } from "@tabler/icons-react";
import { useToast } from "@/components/feedback";
import { apiErrorMessage, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { setUnsaved } from "@/lib/unsaved";
import {
  PAYMENT_INSTRUCTION_KEYS,
  PAYMENT_INSTRUCTION_LABELS,
  emptyPaymentConfig,
  normalizePaymentConfig,
  paymentConfigBody,
  validatePaymentConfig,
  type PaymentConfig,
  type PaymentInstructionKey,
} from "@/lib/paymentConfig";
import {
  campaignQuote,
  DEFAULT_ECONOMICS,
  ECONOMICS_FIELDS,
  economicsChangedBody,
  economicsInputs,
  normalizeEconomics,
  validateEconomics,
  type EconomicsKey,
  type SponsorEconomics,
} from "@/lib/sponsorAdmin";

interface SettingsApiShape {
  usdToTomanRate: number;
  defaultTicketPriceUsd: number;
  defaultMarginPct: number;
  starsToUsdRate: number;
  referralBonusUsd?: number;
  minDepositUsd?: number;
  minDepositToman?: number;
  usdRateAuto?: boolean;
  usdRateSyncedAt?: string | null;
  updatedBy: string | null;
  updatedAt: string; // ISO
}

type SettingsGroup = "rates" | "listings" | "sponsors" | "payments";

const GROUPS: Array<{ key: SettingsGroup; label: string }> = [
  { key: "rates", label: "Rates" },
  { key: "listings", label: "Listings & referrals" },
  { key: "sponsors", label: "Sponsor economics" },
  { key: "payments", label: "Payments & support" },
];

function formatUpdatedAt(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function extractMessage(body: unknown, fallback: string): string {
  return apiErrorMessage(body, fallback);
}

export function Settings() {
  const { token } = useAuth();
  const toast = useToast();

  const [settings, setSettings] = useState<SettingsApiShape | null>(null);
  const [rateInput, setRateInput] = useState("");
  const [rateAuto, setRateAuto] = useState(false);
  const [ticketPriceInput, setTicketPriceInput] = useState("");
  const [marginInput, setMarginInput] = useState("");
  const [starsRateInput, setStarsRateInput] = useState("");
  const [referralBonusInput, setReferralBonusInput] = useState("");
  const [minDepositInput, setMinDepositInput] = useState("");
  const [minTomanInput, setMinTomanInput] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [paymentConfig, setPaymentConfig] = useState<PaymentConfig>(emptyPaymentConfig());
  const [instructionInputs, setInstructionInputs] = useState<Record<PaymentInstructionKey, string>>(
    () => Object.fromEntries(PAYMENT_INSTRUCTION_KEYS.map((k) => [k, ""])) as Record<PaymentInstructionKey, string>,
  );
  // Sponsor economics (P3): read from the same settings payload (flat keys
  // or nested economics object; defaults when the backend doesn't expose
  // them yet), written back as only the flat keys that changed.
  const [economics, setEconomics] = useState<SponsorEconomics>(DEFAULT_ECONOMICS);
  const [economicsFromBackend, setEconomicsFromBackend] = useState(false);
  const [economicsInput, setEconomicsInput] = useState<Record<EconomicsKey, string>>(
    () => economicsInputs(DEFAULT_ECONOMICS),
  );
  const [supportUrlInput, setSupportUrlInput] = useState("");
  const [supportUsernameInput, setSupportUsernameInput] = useState("");
  const [termsUrlInput, setTermsUrlInput] = useState("");

  const [group, setGroup] = useState<SettingsGroup>("rates");
  const [loadNonce, setLoadNonce] = useState(0);
  // Kept in step with the form below; cleared when the screen goes away.
  const dirtyRef = useRef(false);
  useEffect(() => {
    setUnsaved(dirtyRef.current);
  });
  useEffect(() => () => setUnsaved(false), []);
  useEffect(() => {
    if (!token) return; // still restoring the session — the effect re-runs once it's ready
    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);

    Promise.all([
      apiFetch("/api/admin/settings", { token, cacheTtlMs: 30_000 }),
      apiFetch("/api/admin/settings/payment-config", { token, cacheTtlMs: 30_000 }).catch(() => null),
    ])
      .then(async ([res, configRes]) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(extractMessage(data, "Couldn't load settings."));
        if (cancelled) return;
        const loaded = data.settings as SettingsApiShape;
        setSettings(loaded);
        setRateInput(String(loaded.usdToTomanRate));
        setRateAuto(loaded.usdRateAuto ?? false);
        setTicketPriceInput(String(loaded.defaultTicketPriceUsd));
        setMarginInput(String(loaded.defaultMarginPct));
        setStarsRateInput(String(loaded.starsToUsdRate));
        setReferralBonusInput(String(loaded.referralBonusUsd ?? 0));
        setMinDepositInput(String(loaded.minDepositUsd ?? 1));
        setMinTomanInput(String(loaded.minDepositToman ?? 100000));
        const loadedEconomics = normalizeEconomics(data);
        setEconomics(loadedEconomics.economics);
        setEconomicsFromBackend(Object.values(loadedEconomics.present).some(Boolean));
        setEconomicsInput(economicsInputs(loadedEconomics.economics));
        if (configRes?.ok) {
          const config = normalizePaymentConfig(await configRes.json().catch(() => null));
          if (cancelled) return;
          setPaymentConfig(config);
          setInstructionInputs(
            Object.fromEntries(
              PAYMENT_INSTRUCTION_KEYS.map((k) => [k, config.paymentInstructions[k] ?? ""]),
            ) as Record<PaymentInstructionKey, string>,
          );
          setSupportUrlInput(config.supportUrl ?? "");
          setSupportUsernameInput(config.supportUsername ?? "");
          setTermsUrlInput(config.termsUrl ?? "");
        }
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
  }, [token, loadNonce]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const rate = Number(rateInput);
    const ticketPrice = Number(ticketPriceInput);
    const margin = Number(marginInput);
    const starsRate = Number(starsRateInput);
    const referralBonus = Number(referralBonusInput);

    if (!Number.isFinite(rate) || rate <= 0 || rate > 100_000_000) {
      setGroup("rates");
      setError("Exchange rate must be between 0 and 100,000,000.");
      return;
    }
    if (!Number.isFinite(ticketPrice) || ticketPrice < 0.01 || ticketPrice > 10_000) {
      setGroup("listings");
      setError("Default ticket price must be between $0.01 and $10,000.");
      return;
    }
    if (!Number.isFinite(margin) || margin < 0 || margin > 200) {
      setGroup("listings");
      setError("Default margin must be between 0% and 200%.");
      return;
    }
    if (!Number.isFinite(starsRate) || starsRate <= 0 || starsRate > 1) {
      setGroup("rates");
      setError("Stars-to-USD rate must be between 0 and 1.");
      return;
    }
    const minDeposit = Number(minDepositInput);
    if (!Number.isFinite(minDeposit) || minDeposit < 0.1 || minDeposit > 1000) {
      setGroup("rates");
      setError("Minimum deposit must be between $0.10 and $1,000.");
      return;
    }
    const minToman = Number(minTomanInput);
    if (!Number.isInteger(minToman) || minToman < 10_000 || minToman > 100_000_000) {
      setGroup("rates");
      setError("Toman minimum must be between 10,000 and 100,000,000.");
      return;
    }
    if (!Number.isFinite(referralBonus) || referralBonus < 0 || referralBonus > 1000) {
      setGroup("listings");
      setError("Referral bonus must be between $0 and $1,000.");
      return;
    }
    const economicsResult = validateEconomics(economicsInput);
    if (!economicsResult.ok) {
      setGroup("sponsors");
      setError(economicsResult.error);
      return;
    }
    const configError = validatePaymentConfig({
      supportUrl: supportUrlInput,
      supportUsername: supportUsernameInput,
      termsUrl: termsUrlInput,
    });
    if (configError) {
      setGroup("payments");
      setError(configError);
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
          usdRateAuto: rateAuto,
          defaultTicketPriceUsd: ticketPrice,
          defaultMarginPct: margin,
          starsToUsdRate: starsRate,
          referralBonusUsd: referralBonus,
          minDepositUsd: minDeposit,
          minDepositToman: minToman,
          // Only economics keys the admin changed (see lib/sponsorAdmin.ts).
          ...economicsChangedBody(economics, economicsResult.value),
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(extractMessage(data, "Couldn't save settings."));
        return;
      }
      const configBody = paymentConfigBody({
        instructions: instructionInputs,
        supportUrl: supportUrlInput,
        supportUsername: supportUsernameInput,
        termsUrl: termsUrlInput,
      });
      const configRes = await apiFetch("/api/admin/settings/payment-config", {
        method: "PUT",
        token,
        body: configBody,
      });
      const configData = await configRes.json().catch(() => null);
      // Backend may not echo economics yet; keep the saved values as the
      // baseline instead of snapping back to defaults.
      const returnedEconomics = normalizeEconomics(data);
      const savedEconomics = Object.values(returnedEconomics.present).some(Boolean)
        ? returnedEconomics.economics
        : economicsResult.value;
      setEconomics(savedEconomics);
      setEconomicsInput(economicsInputs(savedEconomics));
      // In auto mode the server keeps its own rate, so resync the field.
      setRateInput(String((data.settings as SettingsApiShape).usdToTomanRate));
      if (!configRes.ok) {
        setSettings(data.settings as SettingsApiShape);
        setError(extractMessage(configData, "Rates saved, but payment config couldn't be saved."));
        return;
      }
      setPaymentConfig(normalizePaymentConfig(configData ?? configBody));
      setSettings(data.settings as SettingsApiShape);
      setSavedNote("Saved.");
      toast("success", "Settings saved.");
      setTimeout(() => setSavedNote(null), 2500);
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setIsSaving(false);
    }
  }

  if (isLoading) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 640 }} role="status" aria-label="Loading settings">
        <div className="skeleton" style={{ height: 44, width: 220 }} />
        {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 132 }} />)}
      </div>
    );
  }

  if (loadError || !settings) {
    return (
      <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap", maxWidth: 640 }}>
        <span>{loadError ?? "Couldn't load settings."}</span>
        <button className="btn" onClick={() => setLoadNonce((n) => n + 1)}>
          <IconRefresh size={16} /> Retry
        </button>
      </div>
    );
  }

  const isDirty =
    rateInput !== String(settings.usdToTomanRate) ||
    rateAuto !== (settings.usdRateAuto ?? false) ||
    ticketPriceInput !== String(settings.defaultTicketPriceUsd) ||
    marginInput !== String(settings.defaultMarginPct) ||
    starsRateInput !== String(settings.starsToUsdRate) ||
    referralBonusInput !== String(settings.referralBonusUsd ?? 0) ||
    minDepositInput !== String(settings.minDepositUsd ?? 1) ||
    minTomanInput !== String(settings.minDepositToman ?? 100000) ||
    PAYMENT_INSTRUCTION_KEYS.some(
      (k) => instructionInputs[k] !== (paymentConfig.paymentInstructions[k] ?? ""),
    ) ||
    ECONOMICS_FIELDS.some(({ key }) => economicsInput[key] !== String(economics[key])) ||
    supportUrlInput !== (paymentConfig.supportUrl ?? "") ||
    supportUsernameInput !== (paymentConfig.supportUsername ?? "") ||
    termsUrlInput !== (paymentConfig.termsUrl ?? "");
  dirtyRef.current = isDirty;

  return (
    <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 640 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-sub">Platform-wide rates and defaults. Changes apply to new requests and listings only.</p>
        </div>
        {isDirty && <span className="pill pill-gold">Unsaved changes</span>}
      </div>
      <div className="section-tabs" role="group" aria-label="Settings groups">
        {GROUPS.map(({ key, label }) => (
          <button key={key} type="button" className="chip" aria-pressed={group === key} onClick={() => setGroup(key)}>
            {label}
          </button>
        ))}
      </div>
      {group === "rates" && (
      <>
      <section>
        <h2 className="section-title" style={{ margin: "0 0 8px", display: "flex", alignItems: "center", gap: 7 }}><IconCash size={16} color="var(--gold-text)" /> Exchange rate (toman per USD)</h2>
        <div
          className="card"
          style={{
            padding: 18,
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
              disabled={rateAuto}
              onChange={(e) => setRateInput(e.target.value)}
              style={{ ...inputStyle, flex: 1 }}
            />
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>toman</span>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, fontSize: 13 }}>
            <input type="checkbox" checked={rateAuto} onChange={(e) => setRateAuto(e.target.checked)} />
            Update automatically (Wallex, with Nerkhsanj as backup)
          </label>
          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: 0 }}>
            {settings.usdRateAuto ? (
              <>
                {settings.usdRateSyncedAt
                  ? `Last synced ${new Date(settings.usdRateSyncedAt).toLocaleString()}.`
                  : "Not synced yet."}
              </>
            ) : settings.updatedBy ? (
              <>
                Last updated by {settings.updatedBy} on {formatUpdatedAt(settings.updatedAt)}.
              </>
            ) : (
              <>Not yet updated by an admin — showing the seeded default.</>
            )}{" "}
            Automatic mode checks the USDT rate every 5 minutes; turn it off to set the rate by
            hand. Toman top-ups and withdrawals lock the rate at submission, so a change only
            affects new requests.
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
        <h2 className="section-title" style={{ margin: "0 0 8px", display: "flex", alignItems: "center", gap: 7 }}><IconStar size={16} color="var(--gold-text)" /> Telegram Stars rate</h2>
        <div
          className="card"
          style={{
            padding: 18,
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
            Telegram rewards developers $0.013 per Star (Bot Developer Terms 6.2.4). This rate is
            used to credit wallet balances when a Stars top-up is confirmed; a higher value gives
            users more than you receive.
          </p>
        </div>
      </section>
      <section>
        <h2 className="section-title" style={{ margin: "0 0 8px" }}>Minimum deposit</h2>
        <div className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="number" min="0.1" max="1000" step="0.01"
              value={minDepositInput}
              onChange={(e) => setMinDepositInput(e.target.value)}
              aria-label="Minimum deposit in USD"
              style={{ ...inputStyle, flex: 1 }}
            />
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>USD</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="number" min="10000" max="100000000" step="1000"
              value={minTomanInput}
              onChange={(e) => setMinTomanInput(e.target.value)}
              aria-label="Minimum deposit in toman"
              style={{ ...inputStyle, flex: 1 }}
            />
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>Toman</span>
          </div>
          <p style={{ fontSize: 11.5, color: "var(--text-muted)", margin: 0, lineHeight: 1.55 }}>
            USD applies to crypto and Stars (Stars follow the current rate). Toman applies to bank and gateway payments.
            Users see a change the next time they open the app.
          </p>
        </div>
      </section>
      </>
      )}

      {group === "listings" && (
      <>
      <section>
        <h2 className="section-title" style={{ margin: "0 0 8px", display: "flex", alignItems: "center", gap: 7 }}><IconTicket size={16} color="var(--gold-text)" /> New listing defaults</h2>
        <div
          className="card"
          style={{
            padding: 18,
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

      <section>
        <h2 className="section-title" style={{ margin: "0 0 8px", display: "flex", alignItems: "center", gap: 7 }}>
          <IconSettings size={16} color="var(--gold-text)" /> Referral bonus
        </h2>
        <div className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>Bonus =</span>
            <input
              type="number" min="0" max="1000" step="0.01"
              value={referralBonusInput}
              onChange={(e) => setReferralBonusInput(e.target.value)}
              aria-label="Referral bonus in USD"
              style={{ ...inputStyle, flex: 1 }}
            />
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>USD</span>
          </div>
          <p style={{ fontSize: 11.5, color: "var(--text-muted)", margin: 0, lineHeight: 1.55 }}>
            Credited for each qualifying referral. Set to $0 to pause referral bonuses.
          </p>
        </div>
      </section>
      </>
      )}

      {group === "sponsors" && (
      <>
      <section>
        <h2 className="section-title" style={{ margin: "0 0 8px", display: "flex", alignItems: "center", gap: 7 }}>
          <IconChartBar size={16} color="var(--gold-text)" /> Sponsor economics
        </h2>
        <div className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ fontSize: 11.5, color: "var(--text-muted)", margin: 0, lineHeight: 1.55 }}>
            Sponsored campaigns only; economics lock at campaign approval, so changes never
            affect campaigns already approved. Ticket revenue first reimburses the sponsor's
            escrow; only revenue above the prize is surplus, split by the share below. At the
            draw threshold (prize ÷ ticket price) the sponsor nets $0; below it, buyers are
            refunded and escrow returns in full.
            {!economicsFromBackend &&
              " The backend doesn't expose these yet — showing the decided defaults; only fields you change are sent on save."}
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            {ECONOMICS_FIELDS.map((field) => (
              <Field key={field.key} label={field.label}>
                <input
                  type="number"
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  value={economicsInput[field.key]}
                  onChange={(e) =>
                    setEconomicsInput((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  aria-label={field.label}
                  style={inputStyle}
                />
                <span style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.45 }}>{field.hint}</span>
              </Field>
            ))}
          </div>
          {(() => {
            const margin = Number(economicsInput.sponsorMarginPercent);
            const share = Number(economicsInput.sponsorSharePercent);
            if (!Number.isFinite(margin) || !Number.isFinite(share)) return null;
            const example = campaignQuote(100, { marginPercent: margin, sharePercent: share });
            return (
              <p style={{ fontSize: 11.5, color: "var(--text-secondary)", margin: 0, lineHeight: 1.55 }}>
                Example — $100 prize at $1/ticket: {example.ticketCount} tickets, draw threshold{" "}
                {example.thresholdTickets}; sellout pays the sponsor $100 back + $
                {example.sponsorShareUsd.toFixed(2)} share, platform $
                {example.platformShareUsd.toFixed(2)}, winner $100 from escrow.
              </p>
            );
          })()}
        </div>
      </section>

      </>
      )}

      {group === "payments" && (
      <>
      <section>
        <h2 className="section-title" style={{ margin: "0 0 8px", display: "flex", alignItems: "center", gap: 7 }}>
          <IconHeadset size={16} color="var(--gold-text)" /> Payment instructions & support
        </h2>
        <div className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ fontSize: 11.5, color: "var(--text-muted)", margin: 0, lineHeight: 1.55 }}>
            Shown to users as plain text in the matching top-up sheet. Leave a field blank to
            hide it (users then see the generic support-instructions note).
          </p>
          {/* Bank transfers go through the toman form, which shows the irr text. */}
          {PAYMENT_INSTRUCTION_KEYS.filter((k) => k !== "bank_transfer").map((key) => (
            <Field key={key} label={PAYMENT_INSTRUCTION_LABELS[key]}>
              <textarea
                value={instructionInputs[key]}
                onChange={(e) =>
                  setInstructionInputs((prev) => ({ ...prev, [key]: e.target.value }))
                }
                rows={3}
                maxLength={2000}
                placeholder="Plain text only — e.g. account/card details and what to put in the receipt reference."
                style={{ ...inputStyle, resize: "vertical", fontFamily: "inherit" }}
              />
            </Field>
          ))}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Field label="Support URL (https)">
              <input
                type="url"
                value={supportUrlInput}
                onChange={(e) => setSupportUrlInput(e.target.value)}
                placeholder="https://…"
                style={inputStyle}
              />
            </Field>
            <Field label="Support Telegram username">
              <input
                type="text"
                value={supportUsernameInput}
                onChange={(e) => setSupportUsernameInput(e.target.value)}
                placeholder="@username"
                style={inputStyle}
              />
            </Field>
          </div>
          <Field label="Terms URL (https)">
            <input
              type="url"
              value={termsUrlInput}
              onChange={(e) => setTermsUrlInput(e.target.value)}
              placeholder="https://…"
              style={inputStyle}
            />
          </Field>
        </div>
      </section>
      </>
      )}

      {error && <p className="alert-error" role="alert" style={{ margin: 0 }}>{error}</p>}
      {savedNote && <p role="status" style={{ fontSize: 13, color: "var(--text-success)", fontWeight: 700, margin: 0 }}>{savedNote}</p>}

      <button type="submit" disabled={isSaving || !isDirty} className="btn btn-gold" style={{ width: "100%", padding: "13px 0", fontSize: 14.5 }}>
        {isSaving ? "Saving…" : isDirty ? "Save settings" : "No changes to save"}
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
  padding: "11px 13px",
  minHeight: 44,
  fontSize: 14,
  background: "var(--surface-2)",
  color: "var(--text-primary)",
  width: "100%",
};
