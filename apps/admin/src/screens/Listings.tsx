// Screen 17 — Listings tab (full management beyond the Overview summary rows). See design.md
// pattern notes: search field, status filter pills (All/Active/Paused/Ended — a plain toggle-
// group, distinct from both the consumer bg-accent tabs and the admin underline page-nav), compact
// "New listing" button, full row-list reusing screen 16's ListingRow pattern exactly, and a plain
// centered-muted-line empty state for a filtered-to-nothing view.
import { useMemo, useState } from "react";
import { IconSearch } from "@tabler/icons-react";
import type { Listing, ListingStatus } from "@/lib/mockData";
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
                padding: "8px 12px 8px 34px",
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
                  {f.label}
                </button>
              );
            })}
          </div>
        </div>

        <button
          onClick={onNewListing}
          style={{
            background: "var(--accent)",
            color: "#fff",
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
        <p style={{ textAlign: "center", fontSize: 13, color: "var(--text-muted)", padding: "32px 0", margin: 0 }}>
          No listings match this filter.
        </p>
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
