// Thin wrapper around the Telegram WebApp SDK (window.Telegram.WebApp).
// Server-side initData validation (HMAC check) happens on the bot-api worker per request —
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
    };
    start_param?: string;
  };
  themeParams: TelegramThemeParams;
  colorScheme: "light" | "dark";
  ready: () => void;
  expand: () => void;
  onEvent: (eventType: string, cb: () => void) => void;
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

export function initTelegramWebApp(): void {
  const webApp = window.Telegram?.WebApp;
  if (!webApp) {
    // Running outside Telegram (e.g. local dev in a plain browser) — no-op.
    return;
  }
  webApp.ready();
  webApp.expand();
  applyThemeParams(webApp.themeParams);
  webApp.onEvent("themeChanged", () => applyThemeParams(webApp.themeParams));
  document.documentElement.dataset.colorScheme = webApp.colorScheme;
}
