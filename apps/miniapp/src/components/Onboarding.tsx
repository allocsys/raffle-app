// Onboarding tutorial (Joe, 27 Dec 2026): swipeable 4-card overlay, shown once
// on first open (App gates on lib/onboarding flag + splash settled) and
// replayable from Profile. Ticket-stub/gold identity, inline SVG scenes (no
// plain emoji), EN+FA, RTL-mirrored swipe/dots, animations always on.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useLanguage, toPersianDigits } from "@/lib/i18n";
import { haptic } from "@/lib/telegram";
import {
  ONBOARDING_CARD_COUNT,
  arrowAction,
  nextCardIndex,
  prevCardIndex,
  swipeAction,
} from "@/lib/onboarding";

interface OnboardingProps {
  /** finished=true via final "Get started" (App drops into feed); false via Skip/Escape. */
  onClose: (finished: boolean, goSponsor?: boolean) => void;
}

export function Onboarding({ onClose }: OnboardingProps) {
  const { language, dir, strings, setLanguage } = useLanguage();
  const t = strings.onboarding;
  const [index, setIndex] = useState(0);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStartX = useRef<number | null>(null);
  const nextButtonRef = useRef<HTMLButtonElement>(null);

  const cards = [
    { title: t.langTitle, body: t.langBody, art: <LanguageArt language={language} onPick={setLanguage} /> },
    { title: t.card1Title, body: t.card1Body, art: <PrizeArt /> },
    { title: t.card2Title, body: t.card2Body, art: <EscrowArt badge={strings.itemCard.escrowed} /> },
    { title: t.card3Title, body: t.card3Body, art: <DrawArt /> },
    { title: t.card4Title, body: t.card4Body, art: <TopUpArt /> },
    { title: t.card5Title, body: t.card5Body, art: <ChannelArt /> },
  ];
  const isLast = index === ONBOARDING_CARD_COUNT - 1;
  // Track travel sign: LTR next card is to the right (translate -100%/card);
  // under RTL flex lays cards right-to-left, so next is +100%/card.
  const sign = dir === "rtl" ? 1 : -1;

  useEffect(() => {
    nextButtonRef.current?.focus();
  }, []);

  function goTo(next: number) {
    if (next === index) return;
    haptic("select");
    setIndex(next);
  }
  function advance() {
    if (isLast) {
      haptic("success");
      onClose(true);
    } else {
      goTo(nextCardIndex(index));
    }
  }
  function skip() {
    haptic("tap");
    onClose(false);
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    dragStartX.current = e.clientX;
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (dragStartX.current == null) return;
    let delta = e.clientX - dragStartX.current;
    // Rubber-band past the first/last card so the ends feel like ends.
    const towardPrev = swipeAction(delta, dir, 0) === "prev";
    const towardNext = swipeAction(delta, dir, 0) === "next";
    if ((index === 0 && towardPrev) || (isLast && towardNext)) delta *= 0.35;
    setDragX(delta);
  }
  function onPointerEnd(e: ReactPointerEvent<HTMLDivElement>) {
    if (dragStartX.current == null) return;
    const action = swipeAction(e.clientX - dragStartX.current, dir);
    dragStartX.current = null;
    setDragging(false);
    setDragX(0);
    if (action === "next") goTo(nextCardIndex(index));
    else if (action === "prev") goTo(prevCardIndex(index));
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      skip();
      return;
    }
    const action = arrowAction(e.key, dir);
    if (action === "next") {
      e.preventDefault();
      goTo(nextCardIndex(index));
    } else if (action === "prev") {
      e.preventDefault();
      goTo(prevCardIndex(index));
    }
  }

  const num = (n: number) => (language === "fa" ? toPersianDigits(n) : String(n));
  const stepLabel = t.stepLabel
    .replace("{current}", num(index + 1))
    .replace("{total}", num(ONBOARDING_CARD_COUNT));

  return (
    <div
      className="ob-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t.title}
      onKeyDown={onKeyDown}
    >
      <div className="ob-shell">
        <div className="ob-topbar">
          <span className="ob-brand" aria-hidden="true">
            <img src="/logo.png" alt="" width="34" height="34" style={{ borderRadius: 9 }} />
          </span>
          <button type="button" className="ob-skip" onClick={skip}>
            {t.skip}
          </button>
        </div>

        <div
          className="ob-viewport"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
        >
          <div
            className="ob-track"
            style={{
              transform: `translateX(calc(${sign * index * 100}% + ${dragX}px))`,
              transition: dragging ? "none" : "transform 0.34s cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            {cards.map((card, i) => (
              <section
                key={card.title}
                className="ob-card"
                aria-hidden={i !== index}
                aria-label={`${num(i + 1)}. ${card.title}`}
              >
                <div className="ob-art" aria-hidden="true">
                  {card.art}
                </div>
                <h2 className="ob-title">{card.title}</h2>
                <p className="ob-body">{card.body}</p>
              </section>
            ))}
          </div>
        </div>

        <div className="ob-dots" role="group" aria-label={stepLabel}>
          {cards.map((card, i) => (
            <button
              key={card.title}
              type="button"
              className="ob-dot"
              data-active={i === index}
              aria-label={t.goToCard.replace("{n}", num(i + 1))}
              aria-current={i === index ? "step" : undefined}
              onClick={() => goTo(i)}
            >
              <span aria-hidden="true" />
            </button>
          ))}
        </div>

        <button
          ref={nextButtonRef}
          type="button"
          className="btn-gold ob-next"
          onClick={advance}
        >
          {isLast ? t.getStarted : t.next}
        </button>

        {isLast && (
          <button type="button" className="ob-channel" onClick={() => onClose(true, true)}>
            {t.haveChannel}
          </button>
        )}
        <span className="ob-live" role="status" aria-live="polite">
          {stepLabel}: {cards[index].title}
        </span>
      </div>
    </div>
  );
}


/* ---- Illustrated scenes: ticket-stub / gold identity, geometric SVG ---- */

const GOLD = "var(--gold)";
const GOLD2 = "var(--gold-2)";
const TEAL = "var(--teal)";
const VIOLET = "var(--violet)";
const CARD = "var(--card)";
const HAIR = "var(--hairline)";
const INK = "#3d2c05";

function Sparkles() {
  return (
    <g fill={GOLD2} aria-hidden="true">
      <path d="M38 44l2.4 6 6 2.4-6 2.4L38 61l-2.4-6.2-6-2.4 6-2.4Z" />
      <path d="M282 34l1.8 4.6 4.6 1.8-4.6 1.8L282 47l-1.8-4.8-4.6-1.8 4.6-1.8Z" />
      <circle cx="296" cy="86" r="3" />
      <circle cx="26" cy="112" r="2.6" />
    </g>
  );
}

function PrizeArt() {
  return (
    <svg viewBox="0 0 320 240" role="presentation">
      <Sparkles />
      {/* channel avatars behind */}
      <circle cx="62" cy="168" r="24" fill={VIOLET} opacity="0.85" />
      <circle cx="62" cy="160" r="9" fill="#fff" opacity="0.9" />
      <path d="M46 184a17 12 0 0 1 32 0Z" fill="#fff" opacity="0.9" />
      <circle cx="262" cy="168" r="24" fill={TEAL} opacity="0.85" />
      <path d="M250 168l22-9-7 20-5-7-8 4 2-8Z" fill="#fff" />
      {/* prize ticket stub */}
      <g transform="rotate(-4 160 118)">
        <rect x="72" y="58" width="176" height="118" rx="16" fill={CARD} stroke={HAIR} strokeWidth="2" />
        <rect x="72" y="58" width="176" height="118" rx="16" fill={GOLD} opacity="0.14" />
        <line x1="202" y1="66" x2="202" y2="168" stroke={HAIR} strokeWidth="2.5" strokeDasharray="5 6" />
        <circle cx="202" cy="58" r="9" fill="var(--void)" />
        <circle cx="202" cy="176" r="9" fill="var(--void)" />
        {/* gift */}
        <rect x="104" y="104" width="58" height="46" rx="6" fill={GOLD} />
        <rect x="98" y="88" width="70" height="18" rx="6" fill={GOLD2} />
        <rect x="128" y="88" width="10" height="62" fill={INK} opacity="0.55" />
        <path d="M133 88c-16 2-22-14-10-18 10-3 12 10 10 18Zm0 0c16 2 22-14 10-18-10-3-12 10-10 18Z" fill={GOLD2} />
        {/* value side */}
        <circle cx="225" cy="102" r="17" fill={GOLD} />
        <text x="225" y="109" textAnchor="middle" fontSize="19" fontWeight="800" fill={INK}>$</text>
        <rect x="210" y="132" width="30" height="7" rx="3.5" fill="var(--text-3)" />
        <rect x="216" y="146" width="18" height="7" rx="3.5" fill="var(--text-3)" opacity="0.65" />
      </g>
    </svg>
  );
}

function EscrowArt({ badge }: { badge: string }) {
  return (
    <svg viewBox="0 0 320 240" role="presentation">
      <Sparkles />
      {/* vault / shield */}
      <path
        d="M160 34l64 22v52c0 46-28 76-64 92-36-16-64-46-64-92V56Z"
        fill={CARD}
        stroke={GOLD}
        strokeWidth="3"
      />
      <path d="M160 48l50 17v43c0 37-22 61-50 74-28-13-50-37-50-74V65Z" fill={GOLD} opacity="0.13" />
      {/* lock */}
      <path d="M138 104v-14a22 22 0 0 1 44 0v14" fill="none" stroke={GOLD2} strokeWidth="9" strokeLinecap="round" />
      <rect x="126" y="102" width="68" height="54" rx="12" fill={GOLD} />
      <circle cx="160" cy="124" r="8" fill={INK} />
      <rect x="156" y="124" width="8" height="16" rx="4" fill={INK} />
      {/* escrowed badge pill */}
      <g>
        <rect x="72" y="196" width="176" height="34" rx="17" fill={TEAL} opacity="0.16" />
        <rect x="72" y="196" width="176" height="34" rx="17" fill="none" stroke={TEAL} strokeWidth="1.5" />
        <circle cx="96" cy="213" r="10" fill={TEAL} />
        <path d="M91 213l4 4 7-8" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <text x="172" y="219" textAnchor="middle" fontSize="15" fontWeight="700" fill="var(--text-success)">
          {badge}
        </text>
      </g>
    </svg>
  );
}

function DrawArt() {
  return (
    <svg viewBox="0 0 320 240" role="presentation">
      <Sparkles />
      {/* draw drum */}
      <circle cx="118" cy="112" r="66" fill={CARD} stroke={HAIR} strokeWidth="2.5" />
      <circle cx="118" cy="112" r="66" fill={VIOLET} opacity="0.12" />
      <circle cx="88" cy="140" r="17" fill={VIOLET} />
      <circle cx="128" cy="150" r="17" fill={TEAL} />
      <circle cx="150" cy="118" r="17" fill="var(--coral)" />
      <circle cx="96" cy="104" r="17" fill={GOLD2} />
      <circle cx="122" cy="82" r="19" fill={GOLD} stroke="#fff" strokeWidth="3" />
      <path d="M122 70l3.6 7.4 8.2 1.2-5.9 5.8 1.4 8.1-7.3-3.8-7.3 3.8 1.4-8.1-5.9-5.8 8.2-1.2Z" fill={INK} />
      <path d="M84 196h68M118 178v18" stroke={HAIR} strokeWidth="6" strokeLinecap="round" />
      {/* verifiable seed dots */}
      <g fill="var(--text-3)">
        <circle cx="196" cy="66" r="3.4" /><circle cx="212" cy="66" r="3.4" />
        <circle cx="228" cy="66" r="3.4" /><circle cx="244" cy="66" r="3.4" />
        <circle cx="260" cy="66" r="3.4" /><circle cx="276" cy="66" r="3.4" />
      </g>
      {/* arrow to wallet */}
      <path d="M196 118h34" stroke={GOLD} strokeWidth="5" strokeLinecap="round" />
      <path d="M222 106l14 12-14 12" fill="none" stroke={GOLD} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      {/* wallet */}
      <rect x="238" y="96" width="64" height="52" rx="12" fill={GOLD} />
      <rect x="238" y="96" width="64" height="52" rx="12" fill={INK} opacity="0.08" />
      <rect x="272" y="112" width="30" height="20" rx="9" fill={INK} opacity="0.75" />
      <circle cx="284" cy="122" r="4.5" fill={GOLD2} />
      <circle cx="262" cy="84" r="15" fill={GOLD2} stroke={GOLD} strokeWidth="3" />
      <text x="262" y="90" textAnchor="middle" fontSize="16" fontWeight="800" fill={INK}>$</text>
    </svg>
  );
}

function TopUpArt() {
  return (
    <svg viewBox="0 0 320 240" role="presentation">
      <Sparkles />
      {/* receipt */}
      <g transform="rotate(-5 108 120)">
        <path d="M66 48h84v132l-10-8-11 8-11-8-10 8-11-8-10 8-11-8-10 8Z" fill={CARD} stroke={HAIR} strokeWidth="2" />
        <rect x="82" y="68" width="52" height="8" rx="4" fill="var(--text-3)" />
        <rect x="82" y="86" width="38" height="8" rx="4" fill="var(--text-3)" opacity="0.65" />
        <rect x="82" y="104" width="46" height="8" rx="4" fill="var(--text-3)" opacity="0.45" />
        <circle cx="108" cy="146" r="17" fill={TEAL} />
        <path d="M99 146l6.5 6.5L118 139" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      {/* coins */}
      <ellipse cx="216" cy="182" rx="42" ry="13" fill={GOLD} opacity="0.55" />
      <ellipse cx="216" cy="168" rx="42" ry="13" fill={GOLD} opacity="0.8" />
      <circle cx="216" cy="128" r="34" fill={GOLD} />
      <circle cx="216" cy="128" r="26" fill="none" stroke={INK} strokeWidth="2.5" opacity="0.35" />
      <text x="216" y="140" textAnchor="middle" fontSize="34" fontWeight="800" fill={INK}>$</text>
      {/* Telegram Star */}
      <path
        d="M268 52l6.2 13.4 14.6 1.8-10.8 10 2.9 14.4L268 84.6l-12.9 7 2.9-14.4-10.8-10 14.6-1.8Z"
        fill={GOLD2}
        stroke={GOLD}
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      {/* $1 ticket chip */}
      <g transform="rotate(4 216 206)">
        <rect x="172" y="192" width="88" height="30" rx="15" fill={CARD} stroke={GOLD} strokeWidth="2.5" />
        <text x="216" y="213" textAnchor="middle" fontSize="16" fontWeight="800" fill="var(--gold-text)">
          $1
        </text>
      </g>
    </svg>
  );
}

function ChannelArt() {
  return (
    <svg viewBox="0 0 320 240" role="presentation">
      <Sparkles />
      <circle cx="160" cy="104" r="58" fill={CARD} stroke={GOLD} strokeWidth="3" />
      <circle cx="160" cy="104" r="58" fill={GOLD} opacity="0.12" />
      <path d="M132 104l56-24-16 52-14-16-20 8 6-14Z" fill={GOLD} />
      <g className="ob-float">
        <circle cx="66" cy="66" r="20" fill={VIOLET} opacity="0.9" />
        <circle cx="254" cy="66" r="20" fill={TEAL} opacity="0.9" />
        <circle cx="66" cy="158" r="16" fill={TEAL} opacity="0.75" />
        <circle cx="254" cy="158" r="16" fill={VIOLET} opacity="0.75" />
      </g>
      <rect x="96" y="192" width="128" height="30" rx="15" fill={GOLD} opacity="0.16" />
      <rect x="96" y="192" width="128" height="30" rx="15" fill="none" stroke={GOLD} strokeWidth="1.5" />
      <path d="M118 207h84" stroke={GOLD} strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

function LanguageArt({ language, onPick }: { language: string; onPick: (l: "en" | "fa") => void }) {
  const btn = (active: boolean): React.CSSProperties => ({
    flex: 1, minHeight: 92, borderRadius: 18, cursor: "pointer",
    border: active ? "2px solid var(--gold)" : "1.5px solid var(--hairline)",
    background: active ? "var(--bg-accent)" : "var(--card)",
    color: "var(--text-1)", fontWeight: 800, fontSize: 20,
    transition: "transform .18s ease, border-color .18s ease, background .18s ease",
    transform: active ? "scale(1.04)" : "scale(1)",
  });
  return (
    <div style={{ display: "flex", gap: 14, width: "100%", padding: "28px 6px" }}>
      <button type="button" style={btn(language === "en")} onClick={() => onPick("en")} aria-pressed={language === "en"}>
        English
        <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-2)", marginTop: 6 }}>Continue in English</div>
      </button>
      <button type="button" style={{ ...btn(language === "fa"), fontFamily: "'Vazirmatn', sans-serif" }} onClick={() => onPick("fa")} aria-pressed={language === "fa"}>
        فارسی
        <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-2)", marginTop: 6 }}>ادامه به فارسی</div>
      </button>
    </div>
  );
}
