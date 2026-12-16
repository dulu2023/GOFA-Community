import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LiveUiApp } from "./preview/ui-redesign/LiveUiExperience.js";
import { updateServiceWorkerInBackground } from "./pwa-update.js";
import { GameErrorBoundary } from "./components/GameErrorBoundary.js";
import { GameBootLoader } from "./components/GameBootLoader.js";
import { clearOfflineDesktopBrowserStorage } from "./offline-desktop-runtime.js";
import { canonicalAppUrl } from './base-path.js';
import "./styles/tokens.css";
import "./styles/reset.css";

const canonical = canonicalAppUrl(window.location.href);
if (canonical) {
  window.location.replace(canonical);
} else {
  const root = document.getElementById("root");
  if (!root) throw new Error("Root element is missing");
  const renderer = createRoot(root);
  void (async () => {
    if (import.meta.env.MODE === "offline-desktop") {
      await clearOfflineDesktopBrowserStorage();
    } else {
      // Safari may deny worker/storage access. Artwork can still load normally
      // over HTTP, so optional offline caching must never prevent sign-in.
      try {
        if ("serviceWorker" in navigator) {
          updateServiceWorkerInBackground(navigator.serviceWorker, () => window.location.reload());
        }
      } catch (cause) {
        console.warn("Offline cache unavailable", cause);
      }
    }
    renderer.render(<StrictMode><GameErrorBoundary><LiveUiApp /></GameErrorBoundary></StrictMode>);
  })().catch(cause => {
    console.error(cause);
    renderer.render(<GameBootLoader label="页面加载遇到问题" detail="请重新加载页面后再试" actionLabel="重新加载" onAction={() => window.location.reload()} />);
  });
}
