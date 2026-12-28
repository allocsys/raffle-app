import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SponsorHub } from "./SponsorHub";
import { ItemCard, type Item } from "@/components/ItemCard";
import { LanguageProvider } from "@/lib/i18n";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function mockFetch(handler: Handler) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderHub() {
  return render(
    <LanguageProvider>
      <SponsorHub onBack={() => {}} />
    </LanguageProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem("raffle-language");
});

describe("SponsorHub apply flow", () => {
  it("no sponsor: intro, verification instructions, username validation, apply", async () => {
    const posts: Array<{ url: string; body: unknown }> = [];
    mockFetch((url, init) => {
      if (url.endsWith("/api/sponsor/me")) return jsonResponse({ sponsor: null });
      if (url.endsWith("/api/sponsor/apply")) {
        posts.push({ url, body: JSON.parse(String(init?.body)) });
        return jsonResponse({
          sponsor: {
            status: "pending",
            channelUsername: "mychannel",
            channelTitle: "My Channel",
            verificationCode: "RAFFLE-1234",
          },
        });
      }
      return jsonResponse({}, 404);
    });
    renderHub();

    expect(await screen.findByText("Run a raffle for your channel")).toBeInTheDocument();
    expect(screen.getByText(/Add @SpinLetbot as an admin/)).toBeInTheDocument();

    const input = screen.getByLabelText(/Your channel username/);
    fireEvent.change(input, { target: { value: "bad name!" } });
    fireEvent.click(screen.getByRole("button", { name: "New campaign" }));
    expect(await screen.findByText(/valid channel username/)).toBeInTheDocument();
    expect(posts).toHaveLength(0);

    fireEvent.change(input, { target: { value: "https://t.me/@mychannel" } });
    fireEvent.click(screen.getByRole("button", { name: "New campaign" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).toEqual({ channel: "mychannel" });

    // Pending state with the verification code to post.
    expect(await screen.findByText("Under review")).toBeInTheDocument();
    expect(screen.getByText("RAFFLE-1234")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
  });

  it("404 from sponsor API degrades to the apply surface, not a blank screen", async () => {
    mockFetch(() => jsonResponse({ error: "not_found" }, 404));
    renderHub();
    expect(await screen.findByText("Run a raffle for your channel")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Your channel username/), {
      target: { value: "@mychannel" },
    });
    fireEvent.click(screen.getByRole("button", { name: "New campaign" }));
    expect(await screen.findByText(/aren't available yet/)).toBeInTheDocument();
  });
});

describe("SponsorHub approved dashboard", () => {
  it("campaigns, escrow panel, share kit, and live quote outcomes", async () => {
    mockFetch((url) => {
      if (url.endsWith("/api/sponsor/me")) {
        return jsonResponse({
          sponsor: {
            status: "approved",
            channelUsername: "mychannel",
            channelTitle: "My Channel",
            subscriberCount: 5000,
            campaignsRun: 0,
            prizesPaidUsd: 0,
          },
        });
      }
      if (url.endsWith("/api/sponsor/campaigns")) {
        return jsonResponse({
          campaigns: [
            {
              id: "c1",
              title: "Phone draw",
              prizeValueUsd: 100,
              status: "awaiting_escrow",
              quote: { ticketCount: 130, threshold: 100, escrowDueUsd: 100 },
            },
            {
              id: "c2",
              itemId: "i2",
              title: "Watch draw",
              prizeValueUsd: 50,
              status: "live",
              ticketsSold: 40,
              endsAt: Date.now() + 2 * 86400_000,
            },
          ],
        });
      }
      if (url.includes("/stats")) {
        return jsonResponse({ stats: { ticketsSold: 40, entries: 31, revenueUsd: 40 } });
      }
      if (url.endsWith("/api/wallet")) return jsonResponse({ balanceUsd: 150, transactions: [] });
      return jsonResponse({}, 404);
    });
    renderHub();

    expect(await screen.findByText("Approved sponsor")).toBeInTheDocument();
    expect(screen.getByText("Awaiting escrow")).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();
    // Escrow panel: balance-aware wallet option + 72h note (no expiry exposed).
    expect(await screen.findByText(/within 72 hours/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pay escrow from wallet" })).toBeEnabled();
    expect(screen.getByText(/\$150\.00/)).toBeInTheDocument();
    // Share kit for the live campaign.
    expect(screen.getByText("https://t.me/SpinLetbot?startapp=item_i2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy English post" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy Persian post" })).toBeInTheDocument();
    // Earnings summary: live $50 campaign locks $50 escrow, share still $0
    // (40 sold < 50 threshold); awaiting-escrow locks nothing.
    expect(screen.getByText("Earnings summary")).toBeInTheDocument();
    expect(screen.getByText("Total earned")).toBeInTheDocument();
    expect(screen.getByText("Escrow locked")).toBeInTheDocument();
    expect(screen.getByText("Pending share")).toBeInTheDocument();
    expect(screen.getAllByText(/\$50\.00/).length).toBeGreaterThan(0);
    // Sales progress bar with threshold caption (40/65 sold, threshold 50).
    const bars = screen.getAllByRole("progressbar", { name: "Ticket sales progress" });
    const bar = bars.find((b) => b.getAttribute("aria-valuemax") === "65");
    expect(bar).toBeDefined();
    expect(bar).toHaveAttribute("aria-valuenow", "40");
    expect(screen.getAllByText(/tickets to the draw threshold/).length).toBeGreaterThan(0);
    // Share variants: switching to Deadline updates the preview + pressed state.
    const deadlineChip = screen.getByRole("button", { name: "Deadline" });
    fireEvent.click(deadlineChip);
    expect(deadlineChip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/days left: Watch draw/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Short" }));
    expect(screen.getByText(/\$1 tickets, prize held in escrow/)).toBeInTheDocument();

    // New campaign form: default $100 prize live quote (PR #83 numbers).
    fireEvent.click(screen.getByRole("button", { name: "New campaign" }));
    expect(await screen.findByText("Live quote")).toBeInTheDocument();
    expect(screen.getByText("130")).toBeInTheDocument(); // tickets
    expect(screen.getAllByText("100").length).toBeGreaterThan(0); // threshold
    expect(screen.getByText(/\$115\.00/)).toBeInTheDocument(); // sellout total
    expect(screen.getAllByText(/net/).length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("If it sells out")).toBeInTheDocument();
    expect(screen.getByText("If it just reaches the threshold")).toBeInTheDocument();
    expect(screen.getByText("If it misses the threshold")).toBeInTheDocument();
    // New-sponsor cap note (campaignsRun 0 / prizesPaid 0).
    expect(screen.getByText(/up to \$200 until their first successful draw/)).toBeInTheDocument();
  });
});

describe("sponsored feed card", () => {
  const item: Item = {
    id: "i1",
    title: "Phone",
    priceUsd: 1,
    priceToman: 580_000,
    oddsDenominator: 130,
    timeLeftLabel: "",
    endsAt: Date.now() + 86400_000,
    ticketsSold: 10,
    ticketsTotal: 130,
    watchlisted: false,
    sponsor: { channelTitle: "My Channel", username: "mychannel", subscriberCount: 5000 },
    escrowed: true,
  };

  it("shows channel, Sponsored label, and escrowed badge", () => {
    render(
      <LanguageProvider>
        <ItemCard item={item} />
      </LanguageProvider>,
    );
    expect(screen.getByText("My Channel")).toBeInTheDocument();
    expect(screen.getByText("Sponsored")).toBeInTheDocument();
    expect(screen.getByText("Prize escrowed")).toBeInTheDocument();
  });

  it("platform items show no sponsored treatment", () => {
    render(
      <LanguageProvider>
        <ItemCard item={{ ...item, sponsor: null, escrowed: false }} />
      </LanguageProvider>,
    );
    expect(screen.queryByText("Sponsored")).not.toBeInTheDocument();
    expect(screen.queryByText("Prize escrowed")).not.toBeInTheDocument();
  });
});

describe("SponsorHub dashboard gate", () => {
  it.each([
    ["pending_review", false],
    ["rejected", false],
    ["awaiting_escrow", true],
  ])("campaign %s -> dashboard shown: %s", async (status, shown) => {
    mockFetch((url) => {
      if (url.endsWith("/api/sponsor/me")) {
        return jsonResponse({ sponsor: { status: "approved", channelUsername: "mychannel" } });
      }
      if (url.endsWith("/api/sponsor/campaigns")) {
        return jsonResponse({ campaigns: [{ id: "c1", title: "Phone draw", prizeValueUsd: 100, status }] });
      }
      return jsonResponse({}, 404);
    });
    renderHub();

    expect(await screen.findByText("Phone draw")).toBeInTheDocument();
    expect(screen.queryByText("Earnings summary") != null).toBe(shown);
    expect(screen.queryByText(/dashboard opens after/) != null).toBe(!shown);
  });
});

describe("SponsorHub campaign form", () => {
  it("uses admin limits and explains a rejected request", async () => {
    mockFetch((url, init) => {
      if (url.endsWith("/api/sponsor/me")) {
        return jsonResponse({
          sponsor: { status: "approved", channelUsername: "mychannel" },
          economics: { minPrizeUsd: 20, maxPrizeUsd: 500, escrowExpiryHours: 48 },
          caps: { maxPrizeUsd: 300, weeklyCap: 2 },
          weeklyApproved: 2,
        });
      }
      if (url.endsWith("/api/sponsor/campaigns")) {
        if (init?.method === "POST") return jsonResponse({ error: "invalid_category" }, 400);
        return jsonResponse({ campaigns: [] });
      }
      return jsonResponse({}, 404);
    });
    renderHub();

    fireEvent.click(await screen.findByRole("button", { name: "New campaign" }));
    expect(screen.getByText(/within 48 hours/)).toBeInTheDocument();
    expect(screen.getByText(/Weekly limit reached \(2 of 2\)/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Prize title"), { target: { value: "Phone" } });
    fireEvent.click(screen.getByRole("button", { name: "Request campaign" }));
    expect(await screen.findByText(/for the category/)).toBeInTheDocument();
  });
});
