import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ScreenErrorBoundary } from "./ScreenErrorBoundary";
import { LanguageProvider } from "@/lib/i18n";

function Boom(): never {
  throw new Error("boom");
}

describe("ScreenErrorBoundary", () => {
  it("shows a fallback with a way back instead of unmounting everything", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onBack = vi.fn();
    render(
      <LanguageProvider>
        <ScreenErrorBoundary onBack={onBack}>
          <Boom />
        </ScreenErrorBoundary>
      </LanguageProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong on this screen.");
    fireEvent.click(screen.getByRole("button"));
    expect(onBack).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
