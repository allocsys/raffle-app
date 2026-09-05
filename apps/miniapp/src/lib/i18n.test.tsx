import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { LanguageProvider, OddsText, toPersianDigits } from "./i18n";

describe("toPersianDigits", () => {
  it("converts each Western digit 0-9 to its Persian glyph", () => {
    expect(toPersianDigits("0123456789")).toBe("۰۱۲۳۴۵۶۷۸۹");
  });

  it("leaves non-digit punctuation untouched (commas, %, :, .)", () => {
    expect(toPersianDigits("1,234.56%")).toBe("۱,۲۳۴.۵۶%");
    expect(toPersianDigits("14:23:05")).toBe("۱۴:۲۳:۰۵");
  });

  it("accepts a number, not just a string", () => {
    expect(toPersianDigits(850)).toBe("۸۵۰");
  });
});

describe("OddsText", () => {
  const STORAGE_KEY = "raffle-language";

  afterEach(() => {
    window.localStorage.removeItem(STORAGE_KEY);
  });

  it("renders a percentage with Western digits under English", () => {
    render(
      <LanguageProvider>
        <OddsText n={850} />
      </LanguageProvider>,
    );
    expect(screen.getByText("0.12%")).toBeInTheDocument();
  });

  it("renders the same percentage with Persian digits under Persian", () => {
    window.localStorage.setItem(STORAGE_KEY, "fa");
    render(
      <LanguageProvider>
        <OddsText n={850} />
      </LanguageProvider>,
    );
    expect(screen.getByText("۰.۱۲%")).toBeInTheDocument();
  });

  it("falls back to an em dash for a non-positive denominator instead of dividing by zero", () => {
    render(
      <LanguageProvider>
        <OddsText n={0} />
      </LanguageProvider>,
    );
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});
