// Screen 10 — Optional manual KYC / age verification (26 Dec 2026 audit fix).
//
// Previously this screen submitted nothing and Settings always showed
// "verified". Now: GET /api/kyc loads the real status, POST /api/kyc
// sends { dateOfBirth, idType, documentReference?, documentFileName?,
// documentDataUrl? } for manual admin review. KYC is OPTIONAL and never
// blocks buying tickets.

import { useEffect, useState, type CSSProperties } from "react";
import { IconCamera, IconClock, IconCircleCheck, IconAlertTriangle } from "@tabler/icons-react";
import { useLanguage } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { mapKycErrorCode } from "@/lib/contracts";

interface KycProps {
  onBack?: () => void;
}

export type KycStatus = "none" | "pending" | "verified" | "rejected" | "unknown";

export function normalizeKycStatus(data: unknown): { status: KycStatus; reason?: string } {
  const raw =
    data && typeof data === "object"
      ? ((data as Record<string, unknown>).kyc as Record<string, unknown> | undefined) ??
        (data as Record<string, unknown>)
      : {};
  const value = String(raw.status ?? "none").toLowerCase();
  const reason =
    typeof raw.reason === "string"
      ? raw.reason
      : typeof raw.rejectionReason === "string"
        ? raw.rejectionReason
        : undefined;
  switch (value) {
    case "verified":
    case "approved":
      return { status: "verified", reason };
    case "pending":
    case "under_review":
    case "in_review":
    case "submitted":
      return { status: "pending", reason };
    case "rejected":
    case "needs_resubmission":
    case "resubmit":
      return { status: "rejected", reason };
    case "none":
    case "not_started":
    case "unverified":
    case "":
      return { status: "none", reason };
    default:
      return { status: "unknown", reason };
  }
}

export function isAdult(dateOfBirth: string, now: Date = new Date()): boolean {
  const dob = new Date(`${dateOfBirth}T00:00:00`);
  if (Number.isNaN(dob.getTime())) return false;
  const eighteenth = new Date(dob.getFullYear() + 18, dob.getMonth(), dob.getDate());
  return eighteenth <= now;
}

const MAX_DOCUMENT_BYTES = 1.5 * 1024 * 1024;

export function Kyc({ onBack }: KycProps) {
  const { strings, dir } = useLanguage();
  const [status, setStatus] = useState<KycStatus | "loading">("loading");
  const [reason, setReason] = useState<string | undefined>(undefined);
  const [showForm, setShowForm] = useState(false);
  const [idType, setIdType] = useState<"passport" | "national">("passport");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [documentReference, setDocumentReference] = useState("");
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/kyc")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        const normalized = normalizeKycStatus(data);
        setStatus(normalized.status);
        setReason(normalized.reason);
      })
      .catch(() => {
        if (!cancelled) setStatus("unknown");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit() {
    if (!dateOfBirth) {
      setError(strings.kyc.invalidDob);
      return;
    }
    if (!isAdult(dateOfBirth)) {
      setError(strings.kyc.under18);
      return;
    }
    if (documentFile && documentFile.size > MAX_DOCUMENT_BYTES) {
      setError(strings.kyc.documentTooLarge);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      let documentDataUrl: string | undefined;
      if (documentFile) {
        documentDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("read_failed"));
          reader.readAsDataURL(documentFile);
        });
      }
      const res = await apiFetch("/api/kyc", {
        method: "POST",
        body: {
          dateOfBirth,
          idType,
          ...(documentReference.trim() ? { documentReference: documentReference.trim() } : {}),
          ...(documentFile
            ? { documentFileName: documentFile.name, documentDataUrl }
            : {}),
        },
      });
      if (!res.ok) {
        const code = mapKycErrorCode(await res.json().catch(() => null));
        if (code) {
          setError(strings.kyc[code]);
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      setStatus("pending");
      setShowForm(false);
    } catch {
      setError(strings.kyc.submitFailed);
    } finally {
      setSubmitting(false);
    }
  }

  const backButton = (
    <button
      onClick={onBack}
      style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
    >
      {dir === "rtl" ? "→" : "←"} {strings.kyc.back}
    </button>
  );

  const formVisible = showForm || status === "none" || status === "unknown";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
      {backButton}
      <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
        {strings.kyc.title}
      </h2>
      <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0 }}>{strings.kyc.intro}</p>

      {status === "loading" && (
        <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0 }}>{strings.kyc.loading}</p>
      )}

      {!formVisible && status !== "loading" && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            textAlign: "center",
            gap: 10,
            background: "var(--surface-1)",
            borderRadius: "var(--radius-card)",
            padding: "32px 20px",
          }}
        >
          {status === "pending" && (
            <>
              <IconClock size={32} stroke={1.5} color="var(--text-2)" />
              <p style={statusTitle}>{strings.kyc.underReviewTitle}</p>
              <p style={statusBody}>{strings.kyc.underReviewBody}</p>
            </>
          )}
          {status === "verified" && (
            <>
              <div
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: "50%",
                  background: "var(--bg-success)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <IconCircleCheck size={30} stroke={1.75} color="var(--text-success)" />
              </div>
              <p style={statusTitle}>{strings.kyc.verifiedTitle}</p>
              <p style={statusBody}>{strings.kyc.verifiedBody}</p>
            </>
          )}
          {status === "rejected" && (
            <>
              <IconAlertTriangle size={32} stroke={1.5} color="var(--coral)" />
              <p style={statusTitle}>{strings.kyc.resubmitTitle}</p>
              <p style={statusBody}>
                {reason ? `${strings.kyc.reasonLabel}: ${reason}` : strings.kyc.resubmitBody}
              </p>
              <button onClick={() => setShowForm(true)} style={primaryBtn}>
                {strings.kyc.resubmitCta}
              </button>
            </>
          )}
        </div>
      )}

      {formVisible && status !== "loading" && (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={fieldLabel}>{strings.kyc.dobLabel}</span>
            <input
              type="date"
              value={dateOfBirth}
              max={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setDateOfBirth(e.target.value)}
              style={inputStyle}
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={fieldLabel}>{strings.kyc.idType}</span>
            <div style={{ display: "flex", gap: 8 }}>
              {(["passport", "national"] as const).map((id) => (
                <button
                  key={id}
                  onClick={() => setIdType(id)}
                  style={{
                    flex: 1,
                    padding: "8px 0",
                    borderRadius: "var(--radius-sm)",
                    border: `1px solid ${idType === id ? "var(--gold)" : "var(--hairline)"}`,
                    background: idType === id ? "var(--bg-accent)" : "var(--surface-1)",
                    color: idType === id ? "var(--gold)" : "var(--text-2)",
                    fontSize: 14,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {id === "passport" ? strings.kyc.passport : strings.kyc.nationalId}
                </button>
              ))}
            </div>
          </div>

          <label
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 8,
              padding: "24px 16px",
              border: "2px dashed var(--hairline)",
              borderRadius: "var(--radius-sm)",
              color: "var(--text-3)",
              cursor: "pointer",
            }}
          >
            <IconCamera size={28} stroke={1.5} />
            <span style={{ fontSize: 12, textAlign: "center" }}>
              {documentFile ? documentFile.name : strings.kyc.uploadHint}
            </span>
            <input
              type="file"
              accept="image/*,.pdf"
              style={{ display: "none" }}
              onChange={(e) => setDocumentFile(e.target.files?.[0] ?? null)}
            />
          </label>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={fieldLabel}>{strings.kyc.documentReference}</span>
            <input
              type="text"
              value={documentReference}
              onChange={(e) => setDocumentReference(e.target.value)}
              maxLength={200}
              style={inputStyle}
            />
            <span style={{ fontSize: 12, color: "var(--text-3)" }}>{strings.kyc.documentHint}</span>
          </div>

          {error && <p style={{ fontSize: 13, color: "var(--coral)", margin: 0 }}>{error}</p>}

          <button
            onClick={handleSubmit}
            disabled={submitting}
            style={{ ...primaryBtn, padding: "16px 0", opacity: submitting ? 0.6 : 1 }}
          >
            {submitting ? strings.kyc.submitting : strings.kyc.submit}
          </button>

          <p style={{ fontSize: 12, color: "var(--text-3)", margin: 0, textAlign: "center" }}>
            {strings.kyc.privacyNote}
          </p>
        </>
      )}
    </div>
  );
}

const statusTitle: CSSProperties = { fontSize: 16, fontWeight: 600, color: "var(--text-1)", margin: 0 };
const statusBody: CSSProperties = { fontSize: 13, color: "var(--text-2)", margin: 0 };
const fieldLabel: CSSProperties = { fontSize: 12, color: "var(--text-2)" };
const inputStyle: CSSProperties = {
  background: "var(--surface-1)",
  border: "1px solid var(--hairline)",
  borderRadius: "var(--radius-sm)",
  padding: "12px 14px",
  fontSize: 15,
  color: "var(--text-1)",
};
const primaryBtn: CSSProperties = {
  marginTop: 8,
  background: "var(--gold)",
  color: "var(--void)",
  border: "none",
  borderRadius: "var(--radius-sm)",
  padding: "10px 20px",
  fontSize: 14,
  fontWeight: 700,
  cursor: "pointer",
};
