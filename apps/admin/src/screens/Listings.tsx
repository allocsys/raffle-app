// Listings tab (27 Dec 2026 redesign): search across title/category/tags,
// status + featured filter chips with counts, sort, clone/feature actions via
// ListingRow, proper empty states.
import { useMemo, useState } from "react";
import { IconPlus, IconSearch } from "@tabler/icons-react";
import {
  filterListings,
  sortListings,
  type Listing,
  type ListingFilter,
  type ListingSort,
} from "@/lib/listings";
import { ListingRow } from "@/components/ListingRow";

interface ListingsProps {
  listings: Listing[];
  onEditListing: (id: string) => void;
  onTogglePause: (id: string) => void;
  onEndListing: (id: string) => void;
  onDeleteListing: (id: string) => void;
  onCloneListing: (id: string) => void;
  onToggleFeatured: (id: string, isFeatured: boolean) => void;
  onNewListing: () => void;
}

const FILTERS: Array<{ key: ListingFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "paused", label: "Paused" },
  { key: "ended", label: "Ended" },
  { key: "featured", label: "Featured" },
];

export function Listings(props: ListingsProps) {
  const { listings, onNewListing } = props;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ListingFilter>("all");
  const [sort, setSort] = useState<ListingSort>("ending");

  const visible = useMemo(
    () => sortListings(filterListings(listings, search, filter), sort),
    [listings, search, filter, sort],
  );
  const countFor = (key: ListingFilter) =>
    key === "all"
      ? listings.length
      : key === "featured"
        ? listings.filter((l) => l.isFeatured).length
        : listings.filter((l) => l.status === key).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Listings</h1>
          <p className="page-sub">
            {listings.filter((l) => l.status === "active").length} active ·{" "}
            {listings.filter((l) => l.isFeatured).length} featured · {listings.length} total
          </p>
        </div>
        <button className="btn btn-gold" onClick={onNewListing}>
          <IconPlus size={17} stroke={2.25} /> New listing
        </button>
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ position: "relative", flex: "1 1 240px", maxWidth: 360 }}>
          <IconSearch
            size={17} color="var(--text-muted)"
            style={{ position: "absolute", insetInlineStart: 13, top: "50%", transform: "translateY(-50%)" }}
          />
          <input
            className="input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, category, tag…"
            aria-label="Search listings"
            style={{ paddingInlineStart: 38, borderRadius: 999 }}
          />
        </label>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} role="group" aria-label="Status filter">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              className="chip"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
            >
              {f.label} ({countFor(f.key)})
            </button>
          ))}
        </div>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--text-secondary)", fontWeight: 600 }}>
          Sort
          <select
            className="input"
            value={sort}
            onChange={(e) => setSort(e.target.value as ListingSort)}
            style={{ width: "auto", borderRadius: 999 }}
            aria-label="Sort listings"
          >
            <option value="ending">Ending soonest</option>
            <option value="sold">Most sold</option>
            <option value="value">Highest value</option>
            <option value="newest">Newest</option>
          </select>
        </label>
      </div>

      {visible.length === 0 ? (
        <div className="empty-state">
          <p style={{ margin: "0 0 14px", fontSize: 14 }}>
            {listings.length === 0
              ? "No listings yet. Create the first one to start selling tickets."
              : "No listings match this search and filter."}
          </p>
          {listings.length === 0 ? (
            <button className="btn btn-gold" onClick={onNewListing}>
              <IconPlus size={16} stroke={2.25} /> New listing
            </button>
          ) : (
            <button
              className="btn"
              onClick={() => { setSearch(""); setFilter("all"); }}
            >
              Clear search &amp; filters
            </button>
          )}
        </div>
      ) : (
        <div className="row-list">
          {visible.map((listing) => (
            <ListingRow
              key={listing.id}
              listing={listing}
              onEdit={props.onEditListing}
              onTogglePause={props.onTogglePause}
              onEndListing={props.onEndListing}
              onDelete={props.onDeleteListing}
              onClone={props.onCloneListing}
              onToggleFeatured={props.onToggleFeatured}
            />
          ))}
        </div>
      )}
    </div>
  );
}
