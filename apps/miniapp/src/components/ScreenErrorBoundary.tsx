import { Component, type ReactNode } from "react";
import { useLanguage } from "@/lib/i18n";

// Without a boundary, any render error (or a failed lazy chunk load) unmounts the whole app and
// leaves a blank Mini App. This keeps the failure to the current screen and offers a way out.
export class ScreenErrorBoundary extends Component<{ onBack: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <ScreenError onBack={this.props.onBack} />;
  }
}

function ScreenError({ onBack }: { onBack: () => void }) {
  const { strings } = useLanguage();
  return (
    <div role="alert" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "48px 0" }}>
      <p style={{ fontSize: 14, color: "var(--text-secondary)", margin: 0, textAlign: "center" }}>{strings.common.screenError}</p>
      <button
        onClick={onBack}
        style={{
          background: "none",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-sm)",
          padding: "10px 20px",
          fontSize: 14,
          color: "var(--text-1)",
          cursor: "pointer",
        }}
      >
        {strings.draw.backToFeed}
      </button>
    </div>
  );
}
