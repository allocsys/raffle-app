// Thin wrapper around the Telegram WebApp SDK (window.Telegram.WebApp).
// Server-side initData validation (HMAC check) happens on the backend worker per request —
// see plan.md Tech Stack "initData validation" section. This module only handles client-side
// bootstrapping: signaling ready, expanding to full height, and syncing Telegram's theme
// params onto our own CSS variables so the app respects the user's Telegram light/dark theme.

export interface TelegramThemeParams {
  bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  secondary_bg_color?: string;
}

interface TelegramWebApp {
  initData: string;
  initDataUnsafe: {
    user?: {
      id: number;
      username?: string;
      first_name?: string;
      last_name?: string;
      language_code?: string;
      photo_url?: string;
    };
    start_param?: string;
  };
  themeParams: TelegramThemeParams;
  colorScheme: "light" | "dark";
  ready: () => void;
  expand: () => void;
  onEvent: (eventType: string, cb: () => void) => void;
  // https://core.telegram.org/bots/webapps#initializing-mini-apps -- opens Telegram's native
  // invoice/payment sheet for a link created via the Bot API's createInvoiceLink (used for
  // Telegram Stars top-ups, see providers.ts's starsProvider). `status` is one of
  // 'paid' | 'cancelled' | 'failed' | 'pending' once the sheet closes.
  openInvoice?: (url: string, callback: (status: string) => void) => void;
  HapticFeedback?: {
    impactOccurred: (style: "light" | "medium" | "heavy" | "rigid" | "soft") => void;
    notificationOccurred: (type: "error" | "success" | "warning") => void;
    selectionChanged: () => void;
  };
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  disableVerticalSwipes?: () => void;
}

declare global {
  interface Window {
    Telegram?: { WebApp: TelegramWebApp };
  }
}

/** Raw initData string to send as `Authorization: tma <initData>` on every backend API call. */
export function getInitData(): string {
  return window.Telegram?.WebApp?.initData ?? "";
}

export function getTelegramUser() {
  return window.Telegram?.WebApp?.initDataUnsafe?.user ?? null;
}

/** Referral code from `/start ref_<code>` deep link, if present (see plan.md Referral System). */
export function getStartParam(): string | undefined {
  return window.Telegram?.WebApp?.initDataUnsafe?.start_param;
}

export type InvoiceStatus = "paid" | "cancelled" | "failed" | "pending";

/**
 * Opens Telegram's native payment sheet for a Stars (or any Bot-API) invoice link. Returns false
 * (and does nothing else) if `openInvoice` isn't available -- e.g. running outside Telegram's
 * WebView (local dev in a plain browser) or an old Telegram client -- so callers can fall back to
 * a plain external link instead of silently doing nothing.
 */
export function openTelegramInvoice(url: string, callback: (status: InvoiceStatus) => void): boolean {
  const webApp = window.Telegram?.WebApp;
  if (!webApp?.openInvoice) return false;
  webApp.openInvoice(url, (status) => callback(status as InvoiceStatus));
  return true;
}

function applyThemeParams(theme: TelegramThemeParams) {
  const root = document.documentElement.style;
  if (theme.bg_color) root.setProperty("--tg-bg-color", theme.bg_color);
  if (theme.text_color) root.setProperty("--tg-text-color", theme.text_color);
  if (theme.hint_color) root.setProperty("--tg-hint-color", theme.hint_color);
  if (theme.link_color) root.setProperty("--tg-link-color", theme.link_color);
  if (theme.button_color) root.setProperty("--tg-button-color", theme.button_color);
  if (theme.button_text_color) root.setProperty("--tg-button-text-color", theme.button_text_color);
  if (theme.secondary_bg_color) root.setProperty("--tg-secondary-bg-color", theme.secondary_bg_color);
}

export type HapticKind = "tap" | "select" | "success" | "warning" | "error";

/** Fire-and-forget haptics; no-op outside Telegram or on old clients. */
export function haptic(kind: HapticKind = "tap"): void {
  try {
    const feedback = window.Telegram?.WebApp?.HapticFeedback;
    if (!feedback) return;
    if (kind === "tap") feedback.impactOccurred("light");
    else if (kind === "select") feedback.selectionChanged();
    else feedback.notificationOccurred(kind);
  } catch {
    // Haptics are decoration -- never let them break an action.
  }
}

export function initTelegramWebApp(): void {
  const webApp = window.Telegram?.WebApp;
  if (!webApp) {
    // Running outside Telegram (e.g. local dev in a plain browser) — no-op.
    return;
  }
  webApp.ready();
  webApp.expand();
  const applyAll = () => {
    applyThemeParams(webApp.themeParams);
    // global.css keys its light palette off this attribute; Telegram's own
    // bg/text params are exposed as --tg-* for components that want them.
    document.documentElement.dataset.colorScheme = webApp.colorScheme;
    const bg = webApp.themeParams.bg_color;
    if (bg) {
      try {
        webApp.setHeaderColor?.(bg);
        webApp.setBackgroundColor?.(bg);
      } catch {
        // Older clients: ignore.
      }
    }
  };
  applyAll();
  webApp.onEvent("themeChanged", applyAll);
}

/** Opens an external link outside the Telegram WebView. */
export function openExternalLink(url: string): void {
  const webApp = window.Telegram?.WebApp as { openLink?: (url: string) => void } | undefined;
  if (webApp?.openLink) webApp.openLink(url);
  else window.open(url, "_blank", "noopener");
}
