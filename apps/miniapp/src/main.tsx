import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { LanguageProvider } from "@/lib/i18n";
import { initTelegramWebApp } from "@/lib/telegram";
import "@/styles/global.css";

initTelegramWebApp();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>,
);
