// Toasts + confirm dialog for admin (27 Dec 2026 upgrades), replacing
// window.confirm/prompt/alert-style flows. No dependencies.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { IconAlertTriangle, IconCheck, IconX } from "@tabler/icons-react";

export interface Toast {
  id: number;
  kind: "success" | "error";
  message: string;
}

const ToastContext = createContext<(kind: Toast["kind"], message: string) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const push = useCallback((kind: Toast["kind"], message: string) => {
    const id = nextId.current++;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
  }, []);

  return (
    <ToastContext.Provider value={push}>
      {children}
      <div
        aria-live="polite"
        style={{
          position: "fixed",
          bottom: 20,
          insetInlineEnd: 20,
          display: "flex",
          flexDirection: "column",
          gap: 8,
          zIndex: 100,
          maxWidth: "min(360px, calc(100vw - 40px))",
        }}
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role={toast.kind === "error" ? "alert" : "status"}
            className="toast-enter"
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              background: "var(--surface-2)",
              border: `1px solid ${toast.kind === "error" ? "var(--danger)" : "var(--success)"}`,
              borderRadius: "var(--radius-card)",
              padding: "12px 14px",
              fontSize: 13,
              boxShadow: "0 12px 32px rgba(0,0,0,0.18)",
              color: "var(--text-primary)",
            }}
          >
            {toast.kind === "error" ? (
              <IconAlertTriangle size={16} color="var(--danger)" style={{ flexShrink: 0, marginTop: 1 }} />
            ) : (
              <IconCheck size={16} color="var(--success)" style={{ flexShrink: 0, marginTop: 1 }} />
            )}
            <span style={{ flex: 1 }}>{toast.message}</span>
            <button
              aria-label="Dismiss"
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
              style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", padding: 2, display: "flex" }}
            >
              <IconX size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export interface ConfirmRequest {
  title: string;
  body?: string;
  confirmLabel: string;
  danger?: boolean;
  /** Optional free-text input (e.g. rejection reason). */
  inputLabel?: string;
  inputPlaceholder?: string;
  inputInitial?: string;
  inputRequired?: boolean;
  /** Optional numeric input (e.g. credited amount). */
  amountLabel?: string;
  amountInitial?: string;
}

export function ConfirmDialog({
  request,
  busy,
  onCancel,
  onConfirm,
}: {
  request: ConfirmRequest;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (values: { note?: string; amountUsd?: number }) => void;
}) {
  const [note, setNote] = useState(request.inputInitial ?? "");
  const [amount, setAmount] = useState(request.amountInitial ?? "");
  const [error, setError] = useState<string | null>(null);
  const firstFieldRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    firstFieldRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  function submit() {
    if (request.inputRequired && !note.trim()) {
      setError(`${request.inputLabel ?? "This field"} is required.`);
      return;
    }
    let amountUsd: number | undefined;
    if (request.amountLabel) {
      amountUsd = Number(amount);
      if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
        setError(`${request.amountLabel} must be a positive number.`);
        return;
      }
    }
    onConfirm({ note: note.trim() || undefined, amountUsd });
  }

  const inputStyle: React.CSSProperties = {
    width: "100%",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-sm)",
    padding: "10px 12px",
    fontSize: 14,
    background: "var(--surface-1)",
    color: "var(--text-primary)",
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={request.title}
      onClick={onCancel}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(10, 8, 20, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
        zIndex: 90,
      }}
    >
      <div
        className="toast-enter"
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "var(--surface-2)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-card)",
          padding: 22,
          width: "100%",
          maxWidth: 420,
          display: "flex",
          flexDirection: "column",
          gap: 14,
          boxShadow: "0 24px 60px rgba(0,0,0,0.3)",
        }}
      >
        <h2 style={{ fontSize: 16, margin: 0 }}>{request.title}</h2>
        {request.body && (
          <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0, lineHeight: 1.55 }}>{request.body}</p>
        )}
        {request.amountLabel && (
          <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
            {request.amountLabel}
            <input
              ref={firstFieldRef}
              type="number"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              style={inputStyle}
            />
          </label>
        )}
        {request.inputLabel && (
          <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
            {request.inputLabel}
            <input
              ref={request.amountLabel ? undefined : firstFieldRef}
              value={note}
              placeholder={request.inputPlaceholder}
              onChange={(e) => setNote(e.target.value)}
              style={inputStyle}
            />
          </label>
        )}
        {error && (
          <p role="alert" style={{ fontSize: 13, color: "var(--danger)", margin: 0 }}>
            {error}
          </p>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button
            onClick={onCancel}
            disabled={busy}
            style={{
              background: "none",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              padding: "10px 16px",
              fontSize: 13,
              fontWeight: 600,
              minHeight: 44,
              color: "var(--text-primary)",
            }}
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={busy}
            style={{
              background: request.danger ? "var(--danger)" : "var(--accent)",
              color: "var(--on-accent)",
              border: "none",
              borderRadius: "var(--radius-sm)",
              padding: "10px 18px",
              fontSize: 13,
              fontWeight: 700,
              minHeight: 44,
              opacity: busy ? 0.65 : 1,
            }}
          >
            {busy ? "Working…" : request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
