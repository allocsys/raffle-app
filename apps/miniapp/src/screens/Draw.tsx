// Screen 3 — Draw / winner reveal. Only the reveal state is scaffolded (per design.md, the live
// spin/countdown state is still TBD since motion can't be mocked statically). Facts list uses
// monospace for the draw seed to read as verifiable data.
import { useLanguage, Ltr } from "@/lib/i18n";

interface DrawProps {
  onBack?: () => void;
}

const MOCK = {
  itemTitle: "iPhone 16 Pro",
  winnerHandle: "@amirk_tg",
  winningTicket: 412,
  totalTickets: 850,
  drawSeed: "f3a9c1e2b7d4",
};

export function Draw({ onBack }: DrawProps) {
  const { strings } = useLanguage();

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "24px 0" }}>
      <div
        style={{
          width: 72,
          height: 72,
          borderRadius: "50%",
          background: "var(--bg-success)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 32,
          color: "var(--text-success)",
        }}
      >
        ✓
      </div>

      <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>{MOCK.itemTitle}</p>
      <p style={{ fontSize: 20, fontWeight: 500, margin: 0 }}>
        <Ltr>{MOCK.winnerHandle}</Ltr> {strings.draw.wonSuffix}
      </p>

      <div
        style={{
          width: "100%",
          background: "var(--surface-1)",
          borderRadius: "var(--radius-sm)",
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <FactRow
          label={strings.draw.winningTicket}
          value={<Ltr>{String(MOCK.winningTicket)}</Ltr>}
        />
        <FactRow
          label={strings.draw.totalTickets}
          value={<Ltr>{String(MOCK.totalTickets)}</Ltr>}
        />
        <FactRow
          label={strings.draw.drawSeed}
          value={<Ltr mono>{MOCK.drawSeed}</Ltr>}
          mono
        />
      </div>

      <button style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 13 }}>
        {strings.draw.verify}
      </button>

      <button
        onClick={onBack}
        style={{
          width: "100%",
          background: "var(--accent)",
          color: "var(--void)",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "14px 0",
          fontSize: 15,
          fontWeight: 500,
        }}
      >
        {strings.draw.backToFeed}
      </button>
    </div>
  );
}

function FactRow({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
      <span style={{ color: "var(--text-secondary)" }}>{label}</span>
      <span style={{ fontFamily: mono ? "var(--font-mono)" : undefined }}>{value}</span>
    </div>
  );
}
