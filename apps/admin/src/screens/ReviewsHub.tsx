// Every admin review queue behind one tab, one sub-tab per queue.
import { lazy, Suspense } from "react";
import { badgeText, sanitizePendingCount } from "@/lib/charts";
import { Reviews } from "@/screens/Reviews";

const Sponsors = lazy(() => import("@/screens/Sponsors").then((m) => ({ default: m.Sponsors })));
const Campaigns = lazy(() => import("@/screens/Campaigns").then((m) => ({ default: m.Campaigns })));

export type ReviewSection = "topups" | "withdrawals" | "kyc" | "sponsors" | "campaigns";

const SECTIONS: Array<{ key: ReviewSection; label: string }> = [
  { key: "topups", label: "Top-ups" },
  { key: "withdrawals", label: "Withdrawals" },
  { key: "kyc", label: "KYC" },
  { key: "sponsors", label: "Sponsors" },
  { key: "campaigns", label: "Campaigns" },
];

export function ReviewsHub({
  section,
  onSectionChange,
  pending,
}: {
  section: ReviewSection;
  onSectionChange: (section: ReviewSection) => void;
  /** null = stats not loaded yet: badge space is reserved, no count claimed. */
  pending?: Record<ReviewSection, number> | null;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div className="section-tabs" role="group" aria-label="Review queues">
        {SECTIONS.map(({ key, label }) => {
          const count = sanitizePendingCount(pending?.[key]);
          const badge = badgeText(count);
          return (
            <button
              key={key}
              className="chip"
              aria-pressed={section === key}
              aria-label={badge ? `${label}, ${count} pending` : label}
              onClick={() => onSectionChange(key)}
            >
              {label}
              <span className="nav-badge-slot" aria-hidden="true">
                {badge && <span className="nav-badge">{badge}</span>}
              </span>
            </button>
          );
        })}
      </div>
      <Suspense
        fallback={
          <div className="skeleton" style={{ height: 128 }} role="status" aria-label="Loading" />
        }
      >
        <div className="screen-enter" key={section}>
          {section === "sponsors" ? <Sponsors /> : section === "campaigns" ? <Campaigns /> : <Reviews kind={section} />}
        </div>
      </Suspense>
    </div>
  );
}
