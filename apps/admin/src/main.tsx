import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { AuthProvider } from "@/lib/auth";
import "@/styles/global.css";

// No initTelegramWebApp() call here — unlike apps/miniapp, the Admin Panel is a plain desktop
// web surface, not a Telegram Mini App (see apps/admin/index.html and design.md screen 14).

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>,
);
