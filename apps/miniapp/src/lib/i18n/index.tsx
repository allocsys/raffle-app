// Batch 5 — Persian + English localization (see design.md "Batch 5"). Two-language dictionary +
// a LanguageProvider that drives `dir`/`lang` on the document root, per the CSS-logical-properties
// RTL strategy (design.md: "one codebase auto-mirrors under dir='rtl'"). Numeral formatting
// (Persian digits) is intentionally NOT implemented here — still an open question in plan.md's
// Open Questions list; numbers stay Western/Latin digits and are wrapped with the <Ltr> helper by
// callers so grouping/punctuation doesn't get bidi-reordered under RTL (design.md's "content that
// must stay LTR regardless of layout direction" caveat — USD/toman figures, ticket counts, draw
// seeds, @handles).
import { createContext, useContext, useEffect, useMemo, useRef, useState, Fragment, type ReactNode } from "react";
import { apiFetch } from "../api";

import { LANGUAGES, LANGUAGE_LIST, isLanguage } from "./languages";
import type { Language, Strings } from "./types";

export { LANGUAGES, LANGUAGE_LIST, isLanguage };
export type { Language, LanguagePack, Strings } from "./types";


export const DICTS = Object.fromEntries(LANGUAGE_LIST.map((l) => [l.code, l.strings])) as Record<Language, Strings>;
const STORAGE_KEY = "raffle-language";

interface LanguageContextValue {
  language: Language;
  dir: "ltr" | "rtl";
  strings: Strings;
  setLanguage: (lang: Language) => void;
  toggleLanguage: () => void;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

function readStoredLanguage(): Language {
  if (typeof window === "undefined") return "en";
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return isLanguage(stored) ? stored : "en";
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(readStoredLanguage);
  const dir = LANGUAGES[language].dir;

  const firstLanguageSync = useRef(true);
  useEffect(() => {
    document.documentElement.dir = dir;
    document.documentElement.lang = language;
    window.localStorage.setItem(STORAGE_KEY, language);
    // Sync explicit toggle to backend so notifications localize (27 Dec 2026).
    // Skip initial mount: stored/default value is not an explicit choice.
    if (firstLanguageSync.current) {
      firstLanguageSync.current = false;
      return;
    }
    void apiFetch("/api/me/language", {
      method: "PUT",
      body: { language },
    }).catch(() => undefined);
  }, [language, dir]);

  const value = useMemo<LanguageContextValue>(
    () => ({
      language,
      dir,
      strings: DICTS[language],
      setLanguage: setLanguageState,
      toggleLanguage: () =>
        setLanguageState((l) => {
          const i = LANGUAGE_LIST.findIndex((p) => p.code === l);
          return LANGUAGE_LIST[(i + 1) % LANGUAGE_LIST.length]!.code;
        }),
    }),
    [language, dir],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error("useLanguage must be used within a LanguageProvider");
  return ctx;
}

// Per-element dir="ltr" override helper (design.md Batch 5 caveat) — wraps content that must stay
// exactly as written, byte-for-byte, regardless of layout direction: crypto addresses, protocol/
// network names (TRC20, BEP20 — these contain digits that are part of a fixed technical name, not
// a quantity), draw seeds (verifiable hex), @handles, referral links. NEVER run digit conversion
// on this content — it needs to stay copy-pasteable and verifiable exactly as displayed.
export function Ltr({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return (
    <span dir="ltr" style={{ fontFamily: mono ? "var(--font-mono)" : undefined, unicodeBidi: "isolate" }}>
      {children}
    </span>
  );
}

// Persian numeral formatting (plan.md Open Questions: "Persian numeral formatting alongside toman/
// USD figures" — now implemented). Converts Western 0-9 to Persian ۰-۹ digit glyphs; anything that
// isn't a digit (commas, currency symbols, decimal points, the ":" in a countdown clock) passes
// through untouched.
export function toPersianDigits(value: string | number): string {
  return LANGUAGES.fa.digits(value);
}

function convertNode(node: ReactNode, digits: (v: string | number) => string): ReactNode {
  if (typeof node === "string" || typeof node === "number") return digits(node);
  if (Array.isArray(node)) {
    return node.map((child, i) => <Fragment key={i}>{convertNode(child, digits)}</Fragment>);
  }
  return node;
}

// For genuine numeric QUANTITIES a person reads as a value — prices, ticket counts, percentages,
// countdowns, odds — as opposed to Ltr's copy-paste/verify-exact data. Renders Persian numerals
// under `fa`, Western digits under `en`, same LTR-isolation as Ltr so grouping/punctuation and
// composed number+word phrases ("۱ از ۸۵۰") don't get bidi-reordered by the surrounding RTL text.
// Any new dictionary function or literal that pre-bakes a number into an untranslated English
// sentence (the old "1 in 850" / "2d 14h left" pattern) defeats this — compose plain words with
// <Num> instead, the same anti-pattern rule that already applies to Ltr.
export function Num({ children }: { children: ReactNode }) {
  const { language } = useLanguage();
  const display = convertNode(children, LANGUAGES[language].digits);
  return (
    <span dir="ltr" style={{ unicodeBidi: "isolate" }}>
      {display}
    </span>
  );
}

// Renders an odds ratio (1 in N) as a percentage, from a plain denominator, so mock data and props
// can store a number instead of a pre-formatted, unlocalizable, unformattable sentence.
// IMPORTANT: this used to compose "1 ${connector} ${n}" (e.g. "1 in 850" / "۱ در ۸۵۰") inside a
// single <Num> isolate. That mixed a translated connector WORD in between two numbers inside an
// LTR-forced block — which reads fine in isolation but gets its reading order scrambled once that
// block sits inside the page's surrounding RTL flow (confirmed on-device). A percentage sidesteps
// this: the isolate now contains only digits + the neutral "%" punctuation, the same safe pattern
// already used for progressPct/ticketsSold elsewhere in the app — no translated word ever goes
// inside a Num/Ltr isolate together with numbers.
export function OddsText({ n }: { n: number }) {
  return <Num>{formatOddsPercent(n)}</Num>;
}

function formatOddsPercent(n: number): string {
  if (!n || n <= 0) return "—";
  const percent = 100 / n;
  if (percent < 0.01) return "<0.01%";
  if (percent < 1) return `${percent.toFixed(2)}%`;
  if (percent < 10) return `${percent.toFixed(1)}%`;
  return `${Math.round(percent)}%`;
}

// Locale-aware countdown, shared by Feed's hero clock and ItemDetail's granular countdown.
// `style: "clock"` -> "2d 14:23:05" (HeroCard). `style: "words"` -> "2d 14h left" (ItemDetail).
//
// IMPORTANT: this used to be `formatCountdown`, a function returning a single string like
// `${days}${daysShort} ${pad(hours)}:${pad(minutes)}:${pad(seconds)}` — daysShort/hoursShort/
// minutesShort/secondsShort/left are full translated words under fa (" روز", " ساعت", "مانده",
// etc, not neutral abbreviations), so that string mixed translated WORDS with numbers, and every
// call site wrapped the whole thing in a single <Num> isolate. That's the exact anti-pattern that
// broke OddsText's reading order under RTL (see OddsText above) — only digits + neutral
// punctuation (%, /, :, .) are safe inside one Num isolate together. Fixed the same way: each
// number gets its own <Num>, and translated words render outside any isolate, as plain RTL-flowed
// text. `days > 0 && style === "clock"` further needs the digit run split in two (the day count,
// then the HH:MM:SS clock) since a translated word sits between them.
export function Countdown({
  msRemaining,
  common,
  style,
}: {
  msRemaining: number;
  common: Strings["common"];
  style: "clock" | "words";
}): ReactNode {
  if (msRemaining <= 0) {
    return style === "clock" ? <Num>00:00:00</Num> : <>{common.ended}</>;
  }
  const totalSeconds = Math.floor(msRemaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (style === "clock") {
    const clock = `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
    if (days <= 0) return <Num>{clock}</Num>;
    return (
      <>
        <Num>{days}</Num>
        {common.daysShort} <Num>{clock}</Num>
      </>
    );
  }

  if (days > 0) {
    return (
      <>
        <Num>{days}</Num>
        {common.daysShort} <Num>{hours}</Num>
        {common.hoursShort} {common.left}
      </>
    );
  }
  if (hours > 0) {
    return (
      <>
        <Num>{hours}</Num>
        {common.hoursShort} <Num>{minutes}</Num>
        {common.minutesShort} {common.left}
      </>
    );
  }
  return (
    <>
      <Num>{minutes}</Num>
      {common.minutesShort} <Num>{seconds}</Num>
      {common.secondsShort} {common.left}
    </>
  );
}
