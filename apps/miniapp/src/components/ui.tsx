// Shared presentational building blocks (27 Dec 2026 upgrades):
// skeletons, empty/error states with retry, progress ring/bar, section heads.
import { useEffect, useRef, type ReactNode } from "react";
import { IconAlertTriangle, IconRefresh, IconX } from "@tabler/icons-react";
import { useLanguage } from "@/lib/i18n";
import { haptic } from "@/lib/telegram";

export function SkeletonCard() {
  return (
    <div className="stub" aria-hidden="true" style={{ cursor: "default" }}>
      <div className="skeleton" style={{ width: 104, minHeight: 104, borderRadius: 0 }} />
      <div className="stub-perf" />
      <div className="stub-info" style={{ gap: 10 }}>
        <div className="skeleton" style={{ height: 16, width: "70%" }} />
        <div className="skeleton" style={{ height: 14, width: "45%" }} />
        <div className="skeleton" style={{ height: 7, width: "100%" }} />
      </div>
    </div>
  );
}

export function SkeletonList({ count = 3 }: { count?: number }) {
  const { strings } = useLanguage();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }} role="status" aria-label={strings.common.loading}>
      {Array.from({ length: count }, (_, i) => (
        <SkeletonCard key={i} />
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  headline,
  body,
  actionLabel,
  onAction,
}: {
  icon?: ReactNode;
  headline: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div
      className="screen-enter"
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        textAlign: "center",
        gap: 8,
        padding: "44px 20px",
        color: "var(--text-3)",
        background: "var(--card)",
        border: "1px dashed var(--hairline)",
        borderRadius: "var(--radius-card)",
      }}
    >
      {icon}
      <p style={{ fontSize: 16, fontWeight: 600, color: "var(--text-1)", margin: 0 }}>{headline}</p>
      {body && <p style={{ fontSize: 13, margin: 0, lineHeight: 1.5 }}>{body}</p>}
      {actionLabel && onAction && (
        <button
          className="btn-gold"
          style={{ padding: "0 22px", marginTop: 8 }}
          onClick={() => {
            haptic("tap");
            onAction();
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { strings } = useLanguage();
  return (
    <div
      role="alert"
      className="screen-enter"
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        textAlign: "center",
        gap: 10,
        padding: "36px 20px",
        background: "var(--card)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        color: "var(--text-2)",
      }}
    >
      <IconAlertTriangle size={30} stroke={1.5} color="var(--coral)" />
      <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>{message}</p>
      {onRetry && (
        <button
          className="btn-ghost"
          onClick={() => {
            haptic("tap");
            onRetry();
          }}
          style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
        >
          <IconRefresh size={16} /> {strings.common.retry}
        </button>
      )}
    </div>
  );
}

export function ProgressBar({ pct, hot = false, label }: { pct: number; hot?: boolean; label?: string }) {
  const value = Math.min(100, Math.max(0, Math.round(pct)));
  return (
    <div
      className="progress-track"
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={`${value}%`}
    >
      <div className={`progress-fill${hot ? " hot" : ""}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </div>
  );
}

export function ProgressRing({
  pct,
  size = 64,
  label,
}: {
  pct: number;
  size?: number;
  label: string;
}) {
  const stroke = 6;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const filled = (Math.min(100, Math.max(0, pct)) / 100) * circumference;
  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }} role="img" aria-label={label}>
      <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--surface-1)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--gold)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${filled} ${circumference}`}
          style={{ transition: "stroke-dasharray 0.5s ease" }}
        />
      </svg>
      <span
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "var(--font-heading)",
          fontWeight: 700,
          fontSize: 14,
          color: "var(--text-1)",
        }}
      >
        {label}
      </span>
    </div>
  );
}

export function SectionHeader({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <h2
        style={{
          fontSize: 13,
          fontFamily: "var(--font-heading)",
          fontWeight: 700,
          color: "var(--text-2)",
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          margin: 0,
        }}
      >
        {children}
      </h2>
      {action}
    </div>
  );
}

/** Focused bottom sheet for money flows (Wallet redesign): backdrop/Esc
 *  dismiss, focus moves in on open and is restored on close. */
export function BottomSheet({
  title,
  closeLabel,
  onClose,
  children,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  return (
    <div
      className="sheet-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={sheetRef} className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-handle" aria-hidden="true" />
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <h2
            style={{
              fontFamily: "var(--font-heading)",
              fontSize: 18,
              fontWeight: 700,
              color: "var(--text-1)",
              margin: 0,
            }}
          >
            {title}
          </h2>
          <button
            ref={closeRef}
            onClick={() => {
              haptic("tap");
              onClose();
            }}
            aria-label={closeLabel}
            style={{
              width: 44,
              height: 44,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "var(--surface-1)",
              border: "1px solid var(--hairline)",
              borderRadius: "50%",
              color: "var(--text-1)",
              cursor: "pointer",
            }}
          >
            <IconX size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
