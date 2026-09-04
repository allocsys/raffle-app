// Screen 10 — KYC / age verification. See design.md pattern notes: submission form with a DOB
// field, ID-type pill tabs (Passport / National ID, same tab pattern as the crypto asset selector),
// a dashed-border upload slot, an intro line stating the requirement + time estimate, and a quiet
// privacy note under submit. Status has three states in the same surface-1 card shape: under review
// (plain clock icon, no circle), verified (icon-in-circle, bg-success — reserved for genuine good
// news), needs resubmission (plain danger icon, no circle, names the specific problem + a resubmit
// CTA). Scaffold: submitting just flips local state to "review" after a short mock delay; no real
// upload/backend call.
import { useState } from "react";
import { IconCamera, IconClock, IconCircleCheck, IconAlertTriangle } from "@tabler/icons-react";
import { useLanguage } from "@/lib/i18n";

interface KycProps {
  onBack?: () => void;
}

type KycState = "form" | "review" | "verified" | "resubmit";

export function Kyc({ onBack }: KycProps) {
  const { strings, dir } = useLanguage();
  const [state, setState] = useState<KycState>("form");
  const [idType, setIdType] = useState<"passport" | "national">("passport");

  const backButton = (
    <button
      onClick={onBack}
      style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
    >
      {dir === "rtl" ? "→" : "←"} {strings.kyc.back}
    </button>
  );

  if (state !== "form") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
        {backButton}
        <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          {strings.kyc.title}
        </h2>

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
          {state === "review" && (
            <>
              <IconClock size={32} stroke={1.5} color="var(--text-2)" />
              <p style={{ fontSize: 16, fontWeight: 600, color: "var(--text-1)", margin: 0 }}>{strings.kyc.underReviewTitle}</p>
              <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0 }}>{strings.kyc.underReviewBody}</p>
            </>
          )}
          {state === "verified" && (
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
              <p style={{ fontSize: 16, fontWeight: 600, color: "var(--text-1)", margin: 0 }}>{strings.kyc.verifiedTitle}</p>
              <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0 }}>{strings.kyc.verifiedBody}</p>
            </>
          )}
          {state === "resubmit" && (
            <>
              <IconAlertTriangle size={32} stroke={1.5} color="var(--coral)" />
              <p style={{ fontSize: 16, fontWeight: 600, color: "var(--text-1)", margin: 0 }}>{strings.kyc.resubmitTitle}</p>
              <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0 }}>{strings.kyc.resubmitBody}</p>
              <button
                onClick={() => setState("form")}
                style={{
                  marginTop: 8,
                  background: "var(--gold)",
                  color: "var(--void)",
                  border: "none",
                  borderRadius: "var(--radius-sm)",
                  padding: "10px 20px",
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {strings.kyc.resubmitCta}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
      {backButton}
      <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
        {strings.kyc.title}
      </h2>
      <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0 }}>{strings.kyc.intro}</p>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <span style={{ fontSize: 12, color: "var(--text-2)" }}>{strings.kyc.dobLabel}</span>
        <input
          type="date"
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--hairline)",
            borderRadius: "var(--radius-sm)",
            padding: "12px 14px",
            fontSize: 15,
            color: "var(--text-1)",
          }}
        />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <span style={{ fontSize: 12, color: "var(--text-2)" }}>{strings.kyc.idType}</span>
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

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
          padding: "32px 16px",
          border: "2px dashed var(--hairline)",
          borderRadius: "var(--radius-sm)",
          color: "var(--text-3)",
        }}
      >
        <IconCamera size={28} stroke={1.5} />
        <p style={{ fontSize: 12, margin: 0, textAlign: "center" }}>{strings.kyc.uploadHint}</p>
      </div>

      <button
        onClick={() => setState("review")}
        style={{
          background: "var(--gold)",
          color: "var(--void)",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "16px 0",
          fontSize: 15,
          fontWeight: 700,
          cursor: "pointer",
        }}
      >
        {strings.kyc.submit}
      </button>

      <p style={{ fontSize: 12, color: "var(--text-3)", margin: 0, textAlign: "center" }}>{strings.kyc.privacyNote}</p>
    </div>
  );
}
