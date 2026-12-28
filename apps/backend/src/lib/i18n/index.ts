// Per-user notification language (en/fa) + localized notification templates.
//
// Language model: users.language is 'en' | 'fa' | null (unset) and
// users.language_explicit marks a deliberate PUT /api/me/language choice.
// Telegram language_code 'fa*' seeds 'fa' at upsert/migration time only
// while language is unset; an explicit choice is never overwritten by
// later initData. Unset/no signal defaults to 'en'.
//
// Templates: every user-facing notification title/body is built here in
// both languages at creation time; enqueueNotification / the set-based
// fan-outs pick the recipient's language inside the same transaction, so
// the in-app record and the Telegram message carry identical text.
// Broadcasts are NOT localized: they stay exactly as the admin wrote them.
// English strings are byte-identical to the pre-i18n call sites. Persian
// is natural plain text (RTL-safe, no markup), Persian digits for
// amounts/counts, money values exact (same cents, only digit glyphs and
// the decimal separator change). Item titles, admin notes and reasons are
// user/admin content and pass through untranslated.

import { en } from "./en";
import { fa, faDigits, formatRial as faRial, formatUsd as faUsd } from "./fa";
import type {
  Language,
  LanguagePack,
  LocalizedNotification,
  LocalizedText,
  NotificationTemplateKey,
  NotificationTemplateParams,
  RefundText,
} from "./types";

export type * from "./types";
export { faDigits };

export const LANGUAGES: Record<Language, LanguagePack> = { en, fa };
export const LANGUAGE_CODES = Object.keys(LANGUAGES) as Language[];

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && Object.hasOwn(LANGUAGES, value);
}

/** Seed from a Telegram language_code: 'fa-IR' -> 'fa'. English is the default, so null. */
export function seedLanguageFromCode(languageCode: string | null | undefined): Language | null {
  const code = languageCode?.toLowerCase().split("-")[0];
  return isLanguage(code) && code !== "en" ? code : null;
}

/** Effective language for a stored value; unknown or unset is 'en'. */
export function effectiveLanguage(stored: string | null | undefined): Language {
  return isLanguage(stored) ? stored : "en";
}

export function formatUsd(language: Language, amountUsd: number): string {
  return language === "fa" ? faUsd(amountUsd) : `$${amountUsd.toFixed(2)}`;
}

export function formatRial(language: Language, amountRial: string | number | bigint): string {
  return language === "fa" ? faRial(amountRial.toString()) : `${amountRial} rial`;
}

export function pickLocalized(text: LocalizedNotification, language: Language): LocalizedText {
  return text[language];
}

function perLanguage<T>(build: (pack: LanguagePack) => T): Record<Language, T> {
  return Object.fromEntries(LANGUAGE_CODES.map((c) => [c, build(LANGUAGES[c])])) as Record<
    Language,
    T
  >;
}

/** Build a notification's text in every language from a typed template. */
export function notificationText<K extends NotificationTemplateKey>(
  key: K,
  params: NotificationTemplateParams[K],
): LocalizedNotification {
  return perLanguage((pack) => pack.templates[key](params));
}

/**
 * Refund fan-out text: the per-buyer ticket count is spliced in SQL
 * (prefix || count || suffix), in the recipient's digits.
 */
export function refundNotificationText(
  title: string,
  reason: "threshold" | "voided" = "threshold",
): Record<Language, RefundText> {
  return perLanguage((pack) => pack.refund(title, reason));
}
