// Screen 3 — Draw / winner reveal. Only the reveal state is scaffolded (per design.md, the live
// spin/countdown state is still TBD since motion can't be mocked statically). Facts list uses
// monospace for the draw seed to read as verifiable data.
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
      <p style={{ fontSize: 20, fontWeight: 500, margin: 0 }}>{MOCK.winnerHandle} won</p>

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
        <FactRow label="Winning ticket" value={String(MOCK.winningTicket)} />
        <FactRow label="Total tickets" value={String(MOCK.totalTickets)} />
        <FactRow label="Draw seed" value={MOCK.drawSeed} mono />
      </div>

      <button style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 13 }}>
        Verify this draw
      </button>

      <button
        onClick={onBack}
        style={{
          width: "100%",
          background: "var(--accent)",
          color: "#fff",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "14px 0",
          fontSize: 15,
          fontWeight: 500,
        }}
      >
        Back to feed
      </button>
    </div>
  );
}

function FactRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
      <span style={{ color: "var(--text-secondary)" }}>{label}</span>
      <span style={{ fontFamily: mono ? "var(--font-mono)" : undefined }}>{value}</span>
    </div>
  );
}
