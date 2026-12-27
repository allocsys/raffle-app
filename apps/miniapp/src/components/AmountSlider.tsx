// Amount slider (Joe, 27 Dec 2026): sliders instead of preset buttons for
// USD/toman deposit + withdrawal, free input kept alongside for exact amounts.
// Toman ranges span orders of magnitude, so they use a log scale; USD is linear.

import type { CSSProperties } from "react";
import { haptic } from "@/lib/telegram";

interface AmountSliderProps {
  /** Current amount in display units (USD or toman); NaN when input is empty. */
  value: number;
  min: number;
  max: number;
  /** Round slider values to this increment (display units). */
  step?: number;
  log?: boolean;
  disabled?: boolean;
  format: (n: number) => string;
  onChange: (n: number) => void;
  ariaLabel: string;
}

const LOG_RESOLUTION = 1000;

export function AmountSlider({
  value,
  min,
  max,
  step = 1,
  log = false,
  disabled = false,
  format,
  onChange,
  ariaLabel,
}: AmountSliderProps) {
  const safeMax = Math.max(max, min);
  const clamped = Number.isFinite(value) ? Math.min(Math.max(value, min), safeMax) : min;

  const sliderValue = log
    ? Math.round(
        ((Math.log(clamped) - Math.log(min)) / (Math.log(safeMax) - Math.log(min) || 1)) *
          LOG_RESOLUTION,
      )
    : clamped;

  function handle(raw: number) {
    let next: number;
    if (log) {
      const ratio = raw / LOG_RESOLUTION;
      next = Math.exp(Math.log(min) + ratio * (Math.log(safeMax) - Math.log(min)));
    } else {
      next = raw;
    }
    next = Math.round(next / step) * step;
    next = Math.min(Math.max(next, min), safeMax);
    haptic("select");
    onChange(next);
  }

  const labelStyle: CSSProperties = { fontSize: 11, color: "var(--text-2)" };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <input
        type="range"
        className="amount-slider"
        aria-label={ariaLabel}
        min={log ? 0 : min}
        max={log ? LOG_RESOLUTION : safeMax}
        step={log ? 1 : step}
        value={sliderValue}
        disabled={disabled || safeMax <= min}
        onChange={(e) => handle(Number(e.target.value))}
        style={{ width: "100%", minHeight: 44, margin: 0 }}
      />
      {/* dir=ltr to match the forced-LTR range track above: min label stays
          under the min end in RTL too (was mirrored away from its end). */}
      <div dir="ltr" style={{ display: "flex", justifyContent: "space-between" }}>
        <span style={labelStyle}>{format(min)}</span>
        <span style={labelStyle}>{format(safeMax)}</span>
      </div>
    </div>
  );
}
