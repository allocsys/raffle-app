// Screen 17 — Listings tab (full management beyond the Overview summary rows). See design.md
// pattern notes: search field, status filter pills (All/Active/Paused/Ended — a plain toggle-
// group, distinct from both the consumer bg-accent tabs and the admin underline page-nav), compact
// "New listing" button, full row-list reusing screen 16's ListingRow pattern exactly, and a plain
// centered-muted-line empty state for a filtered-to-nothing view.
import { useMemo, useState } from "react";
import { IconSearch } from "@tabler/icons-react";
import type { Listing, ListingStatus } from "@/lib/listings";
import { ListingRow } from "@/components/ListingRow";

interface ListingsProps {
  listings: Listing[];
  onEditListing: (id: string) => void;
  onTogglePause: (id: string) => void;
  onDeleteListing: (id: string) => void;
  onNewListing: () => void;
}

const FILTERS: Array<{ key: "all" | ListingStatus; label: string }> = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "paused", label: "Paused" },
  { key: "ended", label: "Ended" },
];

export function Listings({ listings, onEditListing, onTogglePause, onDeleteListing, onNewListing }: ListingsProps) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | ListingStatus>("all");

  const filtered = useMemo(() => {
    return listings.filter((l) => {
      const matchesFilter = filter === "all" || l.status === filter;
      const matchesSearch = l.title.toLowerCase().includes(search.trim().toLowerCase());
      return matchesFilter && matchesSearch;
    });
  }, [listings, search, filter]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flex: 1, minWidth: 240 }}>
          <div style={{ position: "relative", flex: 1, maxWidth: 280 }}>
            <IconSearch
              size={16}
              stroke={1.75}
              color="var(--text-muted)"
              style={{ position: "absolute", insetInlineStart: 10, top: "50%", transform: "translateY(-50%)" }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search listings"
              style={{
                width: "100%",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
                padding: "10px 12px 10px 36px",
                minHeight: 42,
                fontSize: 13,
                background: "var(--surface-2)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <div style={{ display: "flex", gap: 6 }}>
            {FILTERS.map((f) => {
              const isActive = f.key === filter;
              return (
                <button
                  key={f.key}
                  onClick={() => setFilter(f.key)}
                  style={{
                    background: isActive ? "var(--surface-1)" : "none",
                    border: "1px solid var(--border)",
                    borderRadius: 999,
                    padding: "6px 12px",
                    fontSize: 12,
                    fontWeight: isActive ? 500 : 400,
                    color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  {f.label} ({f.key === "all" ? listings.length : listings.filter((l) => l.status === f.key).length})
                </button>
              );
            })}
          </div>
        </div>

        <button
          onClick={onNewListing}
          style={{
            background: "var(--accent)",
            color: "var(--on-accent)",
            border: "none",
            borderRadius: "var(--radius-sm)",
            padding: "6px 12px",
            fontSize: 13,
            fontWeight: 500,
            whiteSpace: "nowrap",
          }}
        >
          New listing
        </button>
      </div>

      {filtered.length === 0 ? (
        <div style={{ textAlign: "center", padding: "36px 20px", border: "1px dashed var(--border)", borderRadius: "var(--radius-card)" }}>
          <p style={{ fontSize: 14, color: "var(--text-muted)", margin: "0 0 12px" }}>No listings match this filter.</p>
          <button
            onClick={() => { setSearch(""); setFilter("all"); }}
            style={{ background: "none", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: "9px 16px", fontSize: 13, fontWeight: 600, minHeight: 42, cursor: "pointer", color: "var(--text-primary)" }}
          >
            Clear search & filters
          </button>
        </div>
      ) : (
        <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
          {filtered.map((listing, i) => (
            <div key={listing.id} style={{ borderTop: i === 0 ? "none" : "1px solid var(--border)" }}>
              <ListingRow listing={listing} onEdit={onEditListing} onTogglePause={onTogglePause} onDelete={onDeleteListing} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
