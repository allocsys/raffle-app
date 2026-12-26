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
    screen.getByText("Reviews").click();
    expect(onChange).toHaveBeenCalledWith("reviews");
  });

  it("calls onChange with the clicked tab's key", async () => {
    mockAdmin = { id: "1", username: "alice", email: "alice@example.com" };
    const onChange = vi.fn();
    render(<AdminNav active="overview" onChange={onChange} />);
    screen.getByText("Listings").click();
    expect(onChange).toHaveBeenCalledWith("listings");
  });
});
