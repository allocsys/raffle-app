import { useEffect, useState } from "react";
import { AGE_REQUIRED_EVENT, apiFetch } from "@/lib/api";
import { useLanguage } from "@/lib/i18n";

/** Opens when the API refuses a purchase/withdrawal for lack of an 18+ declaration. */
export function AgeGate() {
  const { language, dir } = useLanguage();
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(AGE_REQUIRED_EVENT, show);
    return () => window.removeEventListener(AGE_REQUIRED_EVENT, show);
  }, []);

  if (!open) return null;
  const t =
    language === "fa"
      ? {
          title: "تأیید سن",
          label: "تأیید می‌کنم که ۱۸ سال یا بیشتر دارم.",
          body: "پس از تأیید، دوباره امتحان کنید.",
          ok: "تأیید",
          cancel: "انصراف",
          error: "ثبت نشد. دوباره امتحان کنید.",
        }
      : {
          title: "Confirm your age",
          label: "I confirm that I am 18 or older.",
          body: "After confirming, try again.",
          ok: "Confirm",
          cancel: "Cancel",
          error: "Couldn't save. Try again.",
        };

  async function confirm() {
    setBusy(true);
    setFailed(false);
    try {
      const res = await apiFetch("/api/me/age-confirmation", {
        method: "PUT",
        body: { confirmed: true },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setOpen(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.title}
      dir={dir}
      style={{ position: "fixed", inset: 0, zIndex: 100, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
    >
      <div style={{ background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: "var(--radius-card)", padding: 18, width: "100%", maxWidth: 360, display: "flex", flexDirection: "column", gap: 14, color: "var(--text-1)" }}>
        <strong>{t.title}</strong>
        <label style={{ display: "flex", gap: 10, fontSize: 14, minHeight: 44, alignItems: "center" }}>
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          {t.label}
        </label>
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{t.body}</span>
        {failed && <span role="alert" style={{ fontSize: 13, color: "var(--coral-text)" }}>{t.error}</span>}
        <div style={{ display: "flex", gap: 10 }}>
          <button className="btn-gold" style={{ flex: 1, minHeight: 48 }} disabled={!checked || busy} onClick={() => void confirm()}>{t.ok}</button>
          <button className="btn-ghost" style={{ flex: 1, minHeight: 48 }} onClick={() => setOpen(false)}>{t.cancel}</button>
        </div>
      </div>
    </div>
  );
}
