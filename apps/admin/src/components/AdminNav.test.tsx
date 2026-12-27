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
  it("offers Users and System tabs, with the pending badge on both nav variants", () => {
    const onChange = vi.fn();
    render(<AdminNav active="overview" onChange={onChange} pendingCount={3} />);
    screen.getAllByText("Users")[0].click();
    expect(onChange).toHaveBeenCalledWith("users");
    screen.getAllByText("System")[0].click();
    expect(onChange).toHaveBeenCalledWith("system");
    expect(screen.getAllByText("3")).toHaveLength(2);
  });

  it("caps the badge at 99+ but keeps the true count in the label", () => {
    render(<AdminNav active="reviews" onChange={() => {}} pendingCount={140} />);
    expect(screen.getAllByText("99+")).toHaveLength(2);
    expect(screen.getAllByLabelText("Reviews, 140 pending")).toHaveLength(2);
  });
});
