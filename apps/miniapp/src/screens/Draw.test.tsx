import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Draw } from "./Draw";
import { LanguageProvider } from "@/lib/i18n";
import { resetSessionForTests } from "@/lib/api";

afterEach(() => {
  vi.unstubAllGlobals();
  resetSessionForTests();
});

// Same shape GET /api/items/:itemId/draw returns: `transcript` is a jsonb object, not a string.
const completed = {
  status: "completed",
  itemTitle: "Phone draw",
  totalTickets: 100,
  ticketsSold: 100,
  winningTicketNumber: 42,
  winnerUsername: "someone",
  winnerFirstName: "Some",
  seed: "abc123",
  seedHash: "def456",
  transcript: {
    algorithm: "sha256-commit-reveal-sold-index-v2",
    soldRanges: [[1, 100]],
    winningTicketNumber: 42,
  },
};

describe("Draw", () => {
  it("renders a completed draw whose transcript is an object", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/draw")
          ? new Response(JSON.stringify(completed), { headers: { "Content-Type": "application/json" } })
          : new Response("{}", { status: 404 }),
      ),
    );
    render(
      <LanguageProvider>
        <Draw itemId="i1" />
      </LanguageProvider>,
    );
    expect(await screen.findByText("Phone draw")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Verify this draw"));
    expect(screen.getByText(/sha256-commit-reveal-sold-index-v2/)).toBeInTheDocument();
  });
});
