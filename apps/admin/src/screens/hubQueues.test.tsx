// Hub queue polish: header pending badges, empty/error/unavailable states,
// and per-row action labels on Sponsors + Campaigns. Fetchers are mocked at
// the lib boundary; filtering/pills stay real.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ToastProvider } from "@/components/feedback";
import { Sponsors } from "./Sponsors";
import { Campaigns } from "./Campaigns";
import { ReviewsHub } from "./ReviewsHub";
import type { Campaign, Sponsor } from "@/lib/sponsorAdmin";

const fetchSponsors = vi.fn();
const fetchCampaigns = vi.fn();

vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ token: "test-token" }),
}));

vi.mock("@/lib/sponsorAdmin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sponsorAdmin")>();
  return {
    ...actual,
    fetchSponsors: (...args: unknown[]) => fetchSponsors(...args),
    fetchCampaigns: (...args: unknown[]) => fetchCampaigns(...args),
  };
});

const sponsor = (id: string, status: Sponsor["status"]): Sponsor => ({
  id,
  channelTitle: `Channel ${id}`,
  channelUsername: `chan${id}`,
  status,
});

const campaign = (id: string, status: Campaign["status"]): Campaign => ({
  id,
  title: `Campaign ${id}`,
  status,
  escrowStatus: status === "awaiting_escrow" ? "submitted" : "none",
});

beforeEach(() => {
  fetchSponsors.mockReset();
  fetchCampaigns.mockReset();
});

describe("Sponsors queue", () => {
  it("badges the header with the pending count and labels row actions", async () => {
    fetchSponsors.mockResolvedValue({
      items: [sponsor("1", "pending"), sponsor("2", "pending"), sponsor("3", "verified")],
      unavailable: false,
    });
    render(
      <ToastProvider>
        <Sponsors />
      </ToastProvider>,
    );
    expect(await screen.findByLabelText("2 pending")).toHaveTextContent("2 pending");
    expect(screen.getByLabelText("Approve Channel 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Reject Channel 2")).toBeInTheDocument();
    expect(screen.getByLabelText("Ban Channel 3")).toBeInTheDocument();
    expect(screen.getByLabelText("Pending, 2 sponsors")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByLabelText("Refresh sponsors")).toBeEnabled();
  });

  it("first-load failure is an error state with retry, not an empty queue", async () => {
    fetchSponsors.mockRejectedValue(new Error("Network down"));
    render(
      <ToastProvider>
        <Sponsors />
      </ToastProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Network down");
    expect(screen.queryByText(/No sponsor applications yet/)).not.toBeInTheDocument();
    fetchSponsors.mockResolvedValue({ items: [], unavailable: false });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/No sponsor applications yet/)).toBeInTheDocument();
  });

  it("unavailable backend and filtered-empty states are announced, with a clear action", async () => {
    fetchSponsors.mockResolvedValue({ items: [], unavailable: true });
    const { unmount } = render(
      <ToastProvider>
        <Sponsors />
      </ToastProvider>,
    );
    expect(await screen.findByText(/Sponsor queue isn't available yet/)).toBeInTheDocument();
    unmount();

    fetchSponsors.mockResolvedValue({ items: [sponsor("1", "verified")], unavailable: false });
    render(
      <ToastProvider>
        <Sponsors />
      </ToastProvider>,
    );
    await screen.findByText("Channel 1");
    fireEvent.change(screen.getByLabelText("Search sponsors"), { target: { value: "zzz" } });
    expect(await screen.findByText("No sponsors match this filter.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search & filters" }));
    expect(await screen.findByText("Channel 1")).toBeInTheDocument();
  });
});

describe("Campaigns queue", () => {
  it("header badge totals review + escrow and labels row actions", async () => {
    fetchCampaigns.mockResolvedValue({
      items: [
        campaign("1", "pending_review"),
        campaign("2", "awaiting_escrow"),
        campaign("3", "live"),
      ],
      unavailable: false,
    });
    render(
      <ToastProvider>
        <Campaigns />
      </ToastProvider>,
    );
    expect(
      await screen.findByLabelText("2 pending: 1 to review, 1 awaiting escrow"),
    ).toHaveTextContent("2 pending");
    expect(screen.getByLabelText("Approve Campaign 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Confirm escrow for Campaign 2")).toBeInTheDocument();
    expect(screen.getByLabelText("Reject receipt for Campaign 2")).toBeInTheDocument();
    expect(screen.getByLabelText("Awaiting escrow, 1 campaign")).toBeInTheDocument();
  });

  it("offers no escrow confirmation before the sponsor submits a receipt", async () => {
    fetchCampaigns.mockResolvedValue({
      items: [{ ...campaign("2", "awaiting_escrow"), escrowStatus: "awaiting" }],
      unavailable: false,
    });
    render(
      <ToastProvider>
        <Campaigns />
      </ToastProvider>,
    );
    expect(await screen.findByText(/Waiting for the sponsor to pay/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Confirm escrow for Campaign 2")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Reject receipt for Campaign 2")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Reject Campaign 2")).not.toBeInTheDocument();
  });

  it("first-load failure is an error state with retry, not an empty queue", async () => {
    fetchCampaigns.mockRejectedValue(new Error("Boom"));
    render(
      <ToastProvider>
        <Campaigns />
      </ToastProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Boom");
    expect(screen.queryByText(/No sponsored campaigns yet/)).not.toBeInTheDocument();
    fetchCampaigns.mockResolvedValue({ items: [], unavailable: true });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/Campaign queue isn't available yet/)).toBeInTheDocument();
  });
});

describe("Reviews sub-tabs", () => {
  const none = { topups: 0, withdrawals: 0, kyc: 0, sponsors: 0, campaigns: 0 };
  it("badges each queue and reserves the slot while stats load", async () => {
    fetchSponsors.mockResolvedValue({ items: [], unavailable: false });
    const { container, rerender } = render(
      <ToastProvider>
        <ReviewsHub section="sponsors" onSectionChange={() => {}} pending={null} />
      </ToastProvider>,
    );
    expect(screen.getByLabelText("Sponsors")).toBeInTheDocument();
    expect(container.querySelectorAll(".nav-badge-slot")).toHaveLength(5);
    expect(container.querySelectorAll(".nav-badge")).toHaveLength(0);

    rerender(
      <ToastProvider>
        <ReviewsHub section="sponsors" onSectionChange={() => {}} pending={{ ...none, sponsors: 2, campaigns: 130 }} />
      </ToastProvider>,
    );
    expect(screen.getByLabelText("Sponsors, 2 pending")).toBeInTheDocument();
    expect(screen.getByLabelText("Campaigns, 130 pending")).toHaveTextContent("99+");
    await screen.findByText(/No sponsor applications yet/);
  });
});
