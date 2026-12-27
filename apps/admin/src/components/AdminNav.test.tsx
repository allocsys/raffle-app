import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { AdminNav } from "./AdminNav";

let mockAdmin: { id: string; username: string; email: string } | null = {
  id: "1",
  username: "alice",
  email: "alice@example.com",
};

// Mocked at the module boundary rather than wrapping in a real <AuthProvider> -- this test is
// specifically about AdminNav consuming the AuthContextValue shape correctly, not about
// AuthProvider's own login/session-restore behavior (covered separately, if/when auth.tsx gets
// its own tests).
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    isAuthenticated: mockAdmin !== null,
    isRestoringSession: false,
    admin: mockAdmin,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

describe("AdminNav", () => {
  it("renders the signed-in admin's username", () => {
    mockAdmin = { id: "1", username: "alice", email: "alice@example.com" };
    render(<AdminNav active="overview" onChange={() => {}} />);
    expect(screen.getByText("alice")).toBeInTheDocument();
  });

  it("does not throw when admin is null (e.g. the instant after logout, before redirect)", () => {
    mockAdmin = null;
    expect(() => render(<AdminNav active="overview" onChange={() => {}} />)).not.toThrow();
  });

  it("offers the Reviews tab for manual queues", () => {
    const onChange = vi.fn();
    render(<AdminNav active="overview" onChange={onChange} />);
    screen.getAllByText("Reviews")[0].click();
    expect(onChange).toHaveBeenCalledWith("reviews");
  });

  it("shows the pending badge on Reviews only when there is pending work", () => {
    const { rerender } = render(<AdminNav active="overview" onChange={() => {}} pendingCount={7} />);
    expect(screen.getAllByText("7").length).toBeGreaterThan(0);
    rerender(<AdminNav active="overview" onChange={() => {}} pendingCount={0} />);
    expect(screen.queryByText("7")).not.toBeInTheDocument();
  });

  it("calls onChange with the clicked tab's key", async () => {
    mockAdmin = { id: "1", username: "alice", email: "alice@example.com" };
    const onChange = vi.fn();
    render(<AdminNav active="overview" onChange={onChange} />);
    screen.getAllByText("Listings")[0].click();
    expect(onChange).toHaveBeenCalledWith("listings");
  });
});

describe("AdminNav v2 tabs", () => {
  it("offers Users and More tabs (bottom bar + desktop share the set)", () => {
    const onChange = vi.fn();
    render(<AdminNav active="overview" onChange={onChange} pendingCount={3} />);
    screen.getAllByText("Users")[0].click();
    expect(onChange).toHaveBeenCalledWith("users");
    screen.getAllByText("More")[0].click();
    expect(onChange).toHaveBeenCalledWith("more");
    // Badge rendered for both nav variants so it is visible on phone too.
    expect(screen.getAllByText("3")).toHaveLength(2);
  });
});

describe("AdminNav More hub badge", () => {
  it("badges More (both nav variants) with an aria pending count", () => {
    render(<AdminNav active="overview" onChange={() => {}} morePendingCount={5} />);
    expect(screen.getAllByText("5")).toHaveLength(2);
    expect(screen.getAllByLabelText("More, 5 pending")).toHaveLength(2);
  });
  it("caps the More badge at 99+ but keeps the true count in the label", () => {
    render(<AdminNav active="more" onChange={() => {}} morePendingCount={140} />);
    expect(screen.getAllByText("99+")).toHaveLength(2);
    expect(screen.getAllByLabelText("More, 140 pending")).toHaveLength(2);
  });
  it("shows no badge and makes no pending claim while stats are unknown/zero", () => {
    const { rerender } = render(
      <AdminNav active="overview" onChange={() => {}} pendingCount={null} morePendingCount={null} />,
    );
    expect(screen.getAllByLabelText("More")).toHaveLength(2);
    expect(screen.getAllByLabelText("Reviews")).toHaveLength(2);
    rerender(<AdminNav active="overview" onChange={() => {}} pendingCount={0} morePendingCount={0} />);
    expect(screen.getAllByLabelText("More")).toHaveLength(2);
    rerender(<AdminNav active="overview" onChange={() => {}} pendingCount={-2} morePendingCount={Number.NaN} />);
    expect(screen.getAllByLabelText("More")).toHaveLength(2);
  });
});
