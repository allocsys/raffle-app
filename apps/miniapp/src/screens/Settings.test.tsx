import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Settings } from "./Settings";
import { LanguageProvider } from "@/lib/i18n";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockFetch() {
  const puts: Array<{ url: string; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PUT") puts.push({ url, body: JSON.parse(String(init.body)) });
    if (url.endsWith("/api/kyc")) return jsonResponse({ status: "verified" });
    if (url.endsWith("/api/wallet"))
      return jsonResponse({ balanceUsd: 25.5, transactions: [{ status: "pending" }] });
    if (url.endsWith("/api/sponsor/me"))
      return jsonResponse({ sponsor: { status: "approved", channelUsername: "mychannel" } });
    if (url.endsWith("/api/referral")) return jsonResponse({ referredCount: 4, earnedUsd: 2.5 });
    if (url.endsWith("/api/auth/me")) return jsonResponse({ user: { id: 1, createdAt: "2026-01-01T00:00:00Z" } });
    if (url.endsWith("/api/me/limits"))
      return jsonResponse({ limits: {}, usage: {}, resetsAt: null });
    if (url.endsWith("/api/me/notification-preferences"))
      return jsonResponse({ preferences: { drawResults: true, walletActivity: true, marketing: false } });
    return jsonResponse({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return puts;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem("raffle-language");
  delete (window as { Telegram?: unknown }).Telegram;
});

describe("Profile redesign", () => {
  it("identity, balance card, sponsor/referral/KYC chips, wallet navigation", async () => {
    mockFetch();
    (window as { Telegram?: unknown }).Telegram = {
      WebApp: {
        initData: "",
        initDataUnsafe: { user: { id: 1, first_name: "Joe", username: "joe" } },
      },
    };
    const onOpenWallet = vi.fn();
    render(
      <LanguageProvider>
        <Settings onOpenWallet={onOpenWallet} />
      </LanguageProvider>,
    );
    expect(screen.getByText("Joe")).toBeInTheDocument();
    expect(screen.getByText("@joe")).toBeInTheDocument();
    expect(await screen.findByText(/\$25\.50/)).toBeInTheDocument();
    expect(await screen.findByText("Approved sponsor")).toBeInTheDocument();
    expect(await screen.findByText(/invited/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Confirm your identity")).not.toBeInTheDocument());
    expect(screen.getByText(/Member since/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("View wallet"));
    expect(onOpenWallet).toHaveBeenCalled();
  });

  it("language toggle switches to Persian RTL copy", async () => {
    mockFetch();
    render(
      <LanguageProvider>
        <Settings />
      </LanguageProvider>,
    );
    fireEvent.click(screen.getByText("فارسی"));
    expect(await screen.findByText("کانال تلگرام دارم")).toBeInTheDocument();
    expect(screen.getByText("پیام‌های ما")).toBeInTheDocument();
  });

  it("money buttons and the limits sheet", async () => {
    const puts = mockFetch();
    const onAddMoney = vi.fn();
    const onTakeOut = vi.fn();
    render(
      <LanguageProvider>
        <Settings onAddMoney={onAddMoney} onTakeOut={onTakeOut} />
      </LanguageProvider>,
    );
    fireEvent.click(screen.getByText("Add money"));
    fireEvent.click(screen.getByText("Take out"));
    expect(onAddMoney).toHaveBeenCalled();
    expect(onTakeOut).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Spending limits"));
    const quick = await screen.findAllByRole("button", { name: "$5" });
    fireEvent.click(quick[1]!);
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() =>
      expect(puts.find((p) => p.url.endsWith("/api/me/limits"))?.body).toEqual({
        dailyDepositLimitUsd: null,
        dailyTicketSpendLimitUsd: 5,
      }),
    );
  });

  it("notification toggles load and PUT partial updates", async () => {
    const puts = mockFetch();
    render(
      <LanguageProvider>
        <Settings />
      </LanguageProvider>,
    );
    fireEvent.click(screen.getByText("Messages from us"));
    const marketing = await screen.findByRole("switch", { name: "Offers & news" });
    expect(marketing).toHaveAttribute("aria-checked", "false");
    fireEvent.click(marketing);
    await waitFor(() =>
      expect(puts.some((p) => p.url.endsWith("/api/me/notification-preferences"))).toBe(true),
    );
  });
});
