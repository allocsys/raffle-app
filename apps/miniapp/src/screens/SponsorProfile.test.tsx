import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { SponsorProfile, clearSponsorProfileCacheForTests } from "./SponsorProfile";
import { Feed } from "./Feed";
import type { Item } from "@/components/ItemCard";
import { LanguageProvider } from "@/lib/i18n";
import { resetSessionForTests } from "@/lib/api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockFetch(handler: (url: string) => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => handler(String(input))),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem("raffle-language");
  clearSponsorProfileCacheForTests();
  resetSessionForTests();
});

const summary = {
  channelTitle: "My Channel",
  username: "mychannel",
  subscriberCount: 5000,
  campaignsRun: 3,
  prizesPaidUsd: 180,
};

describe("SponsorProfile", () => {
  it("renders fetched profile + campaigns; campaign tap opens item detail", async () => {
    mockFetch((url) => {
      if (url.endsWith("/api/sponsors/mychannel")) {
        return jsonResponse({
          sponsor: { ...summary, subscriberCount: 6000 },
          campaigns: [
            {
              id: "c1",
              itemId: "i1",
              title: "Phone draw",
              prizeValueUsd: 100,
              status: "live",
              ticketsSold: 40,
              ticketsTotal: 130,
              threshold: 100,
            },
            { title: "No-id draw", status: "completed" },
          ],
        });
      }
      return jsonResponse({}, 404);
    });
    const onSelectItem = vi.fn();
    render(
      <LanguageProvider>
        <SponsorProfile username="mychannel" summary={summary} onBack={() => {}} onSelectItem={onSelectItem} />
      </LanguageProvider>,
    );

    // Summary renders instantly, fetched stats replace it.
    expect(screen.getByText("My Channel")).toBeInTheDocument();
    expect(await screen.findByText("6,000")).toBeInTheDocument();
    expect(screen.getByText("Campaigns run")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Ticket sales progress" })).toHaveAttribute(
      "aria-valuenow",
      "40",
    );
    fireEvent.click(screen.getByRole("button", { name: "Phone draw" }));
    expect(onSelectItem).toHaveBeenCalledWith("i1");
    // Campaign without an id is not a button.
    expect(screen.queryByRole("button", { name: "No-id draw" })).not.toBeInTheDocument();
    expect(screen.getByText("No-id draw")).toBeInTheDocument();
  });

  it("404 degrades to item summary + honest unavailable note + empty campaigns", async () => {
    mockFetch(() => jsonResponse({ error: "not_found" }, 404));
    render(
      <LanguageProvider>
        <SponsorProfile username="mychannel" summary={summary} onBack={() => {}} />
      </LanguageProvider>,
    );
    expect(await screen.findByText(/full sponsor profile isn't available yet/)).toBeInTheDocument();
    expect(screen.getByText("My Channel")).toBeInTheDocument();
    expect(screen.getByText("5,000")).toBeInTheDocument();
    expect(screen.getByText("No campaigns listed yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View channel/ })).toHaveAttribute(
      "href",
      "https://t.me/mychannel",
    );
  });

  it("server error without summary shows retryable error state", async () => {
    mockFetch(() => jsonResponse({ error: "boom" }, 500));
    render(
      <LanguageProvider>
        <SponsorProfile username="otherchan" onBack={() => {}} />
      </LanguageProvider>,
    );
    expect(await screen.findByText(/Couldn't load this sponsor profile/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
  });
});

describe("Feed sponsored chip", () => {
  const base: Item = {
    id: "p1",
    title: "Platform prize",
    priceUsd: 1,
    priceToman: 580_000,
    oddsDenominator: 100,
    timeLeftLabel: "",
    endsAt: Date.now() + 2 * 86400_000,
    ticketsSold: 10,
    ticketsTotal: 100,
    watchlisted: false,
    category: "Tech",
  };
  const sponsored: Item = {
    ...base,
    id: "s1",
    title: "Channel prize",
    endsAt: Date.now() + 86400_000,
    sponsor: { channelTitle: "My Channel", username: "mychannel" },
    escrowed: true,
  };

  function renderFeed(items: Item[]) {
    mockFetch(() => jsonResponse({ winners: [] }));
    return render(
      <LanguageProvider>
        <Feed items={items} loading={false} error={false} onToggleWatchlist={() => {}} onSelectItem={() => {}} />
      </LanguageProvider>,
    );
  }

  const openFilters = () => fireEvent.click(screen.getByRole("button", { name: "Sort and filter" }));

  it("Sponsored chip filters, composes with category, aria-pressed tracks state", () => {
    renderFeed([base, sponsored]);
    openFilters();
    const chip = screen.getByRole("button", { name: "Sponsored" });
    expect(chip).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Channel prize")).toBeInTheDocument();
    expect(screen.queryByText("Platform prize")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show results" }));
    // Category with no sponsored match -> empty state, clear restores all.
    fireEvent.click(screen.getByRole("button", { name: "Tech" }));
    expect(screen.getByText("Channel prize")).toBeInTheDocument();
    openFilters();
    const sourceGroup = screen.getByRole("group", { name: "Filter by sponsor" });
    fireEvent.click(within(sourceGroup).getByRole("button", { name: "All" }));
    expect(screen.getByText("Platform prize")).toBeInTheDocument();
  });

  it("empty state when no sponsored raffles exist", () => {
    renderFeed([base]);
    openFilters();
    fireEvent.click(screen.getByRole("button", { name: "Sponsored" }));
    fireEvent.click(screen.getByRole("button", { name: "Show results" }));
    expect(screen.getByText("No sponsored raffles right now")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Platform prize")).toBeInTheDocument();
  });
});
