import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { LanguageProvider } from "@/lib/i18n";
import { Onboarding } from "./Onboarding";

function renderOnboarding(lang: "en" | "fa" = "en") {
  window.localStorage.setItem("raffle-language", lang);
  const onClose = vi.fn();
  const utils = render(
    <LanguageProvider>
      <Onboarding onClose={onClose} />
    </LanguageProvider>,
  );
  return { onClose, ...utils };
}

afterEach(() => {
  window.localStorage.removeItem("raffle-language");
});

describe("Onboarding", () => {
  it("renders as a labelled dialog with skip, dots and Next on card 1", () => {
    renderOnboarding();
    expect(screen.getByRole("dialog", { name: "How Spinlet works" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skip" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Choose your language" })).toBeInTheDocument();
    expect(screen.getByText(/Card 1 of 6/)).toBeInTheDocument();
    for (let n = 1; n <= 6; n++) {
      expect(screen.getByRole("button", { name: `Go to card ${n}` })).toBeInTheDocument();
    }
  });

  it("Next walks all 6 cards; final Get started finishes (drops into feed)", () => {
    const { onClose } = renderOnboarding();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/Card 2 of 6/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/Card 3 of 6/)).toBeInTheDocument();
    expect(screen.getByText("Prize escrowed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/Card 4 of 6/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/Card 5 of 6/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/Card 6 of 6/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "I have a channel" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it("Skip closes without finishing; Escape does the same", () => {
    const first = renderOnboarding();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(first.onClose).toHaveBeenCalledWith(false);
    first.unmount();

    const second = renderOnboarding();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(second.onClose).toHaveBeenCalledWith(false);
  });

  it("dots jump to a card and arrow keys navigate (LTR)", () => {
    renderOnboarding();
    fireEvent.click(screen.getByRole("button", { name: "Go to card 3" }));
    expect(screen.getByText(/Card 3 of 6/)).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    expect(screen.getByText(/Card 4 of 6/)).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowLeft" });
    expect(screen.getByText(/Card 3 of 6/)).toBeInTheDocument();
  });

  it("swipe left advances, swipe right goes back, small drag snaps back (LTR)", () => {
    const { container } = renderOnboarding();
    const viewport = container.querySelector(".ob-viewport")!;
    fireEvent.pointerDown(viewport, { clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(viewport, { clientX: 220, pointerId: 1 });
    fireEvent.pointerUp(viewport, { clientX: 220, pointerId: 1 });
    expect(screen.getByText(/Card 2 of 6/)).toBeInTheDocument();

    fireEvent.pointerDown(viewport, { clientX: 100, pointerId: 1 });
    fireEvent.pointerUp(viewport, { clientX: 190, pointerId: 1 });
    expect(screen.getByText(/Card 1 of 6/)).toBeInTheDocument();

    fireEvent.pointerDown(viewport, { clientX: 200, pointerId: 1 });
    fireEvent.pointerUp(viewport, { clientX: 185, pointerId: 1 });
    expect(screen.getByText(/Card 1 of 6/)).toBeInTheDocument();
  });

  it("FA: Persian copy/digits, RTL swipe right advances", () => {
    const { container } = renderOnboarding("fa");
    expect(screen.getByRole("dialog", { name: "اسپینلت چطور کار می‌کند" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "رد کردن" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "بعدی" })).toBeInTheDocument();
    expect(screen.getByText(/کارت ۱ از ۶/)).toBeInTheDocument();
    const viewport = container.querySelector(".ob-viewport")!;
    fireEvent.pointerDown(viewport, { clientX: 100, pointerId: 1 });
    fireEvent.pointerUp(viewport, { clientX: 190, pointerId: 1 });
    expect(screen.getByText(/کارت ۲ از ۶/)).toBeInTheDocument();
    expect(screen.getByText("جایزه سپرده‌شده")).toBeInTheDocument();
  });
});
