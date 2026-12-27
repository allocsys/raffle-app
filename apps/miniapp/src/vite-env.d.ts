/// <reference types="vite/client" />

interface Window {
  /** Set by the static intro splash in index.html; called on first load settle. */
  __raffleSplashDone?: () => void;
}
