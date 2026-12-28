import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The Vibhav theme defines every token; it loads first so each stylesheet
// after it, including the legacy aliases, resolves against it.
import "./theme/vibhav.css";
import "./styles.css";
import "./planetary.css";
import App from "./App.jsx";
// Orbital clarity: the shared component layer (glass, buttons, surfaces).
// After every App stylesheet so it wins at equal specificity; before the
// phone layout, which still overrides it at its width.
import "./theme/orbital.css";
// Last, so the phone layout overrides every other sheet at its width.
import "./mobile.css";
// Public legal pages must also be styled before their lazy JS chunk loads,
// including the prerendered version viewed without JavaScript.
import "./legal.css";
// The Windows desktop app's title bar strip; inert in a browser.
import "./desktop.css";
import { markDesktopApp } from "./desktop-app.js";
import { readMotionPreference, resolveReducedMotion } from "./chat-topography.js";

// Before the first paint, so a reader who chose to reduce motion never sees an animation start.
try {
  const deviceReduces = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  if (resolveReducedMotion(readMotionPreference(localStorage), deviceReduces)) document.documentElement.setAttribute("data-motion", "reduce");
} catch { /* storage or media queries unavailable: follow the device through CSS */ }
import Sentry from "./sentry.js";
import ErrorFallback from "./components/ErrorFallback.jsx";
import { PUBLIC_PAGES, publicPagePath } from "./public-pages.js";
import { startCreditsPolicySync } from "./credits-guard.js";
import { preloadLegal } from "./legal-page.jsx";
// Direct .html and trailing-slash visits must render the same public view.
// The bare root retains its billing/auth callback handling.
const publicPath = publicPagePath(window.location.pathname);
if (window.location.pathname !== "/" && PUBLIC_PAGES[publicPath] && window.location.pathname !== publicPath) {
  window.history.replaceState(window.history.state, "", `${publicPath}${window.location.search}${window.location.hash}`);
}
// The Windows app's own look (desktop.css): <body> gets .is-desktop-app.
markDesktopApp();
// The credits wording follows the server's policy (now, on focus, and every few minutes), and a
// mismatch with what this build's static pages say is recorded for operators.
startCreditsPolicySync();
const root = document.getElementById("root");
const start = () => createRoot(root).render(<StrictMode><Sentry.ErrorBoundary fallback={<ErrorFallback />}><App /></Sentry.ErrorBoundary></StrictMode>);
// A prerendered legal page is already on screen: it stays until the code that replaces it has arrived, so the page never blanks.
if (root.hasAttribute("data-prerendered") && ["/terms", "/privacy", "/guarantee"].includes(publicPagePath(window.location.pathname))) preloadLegal().then(start, start);
else start();

import "./workspace-controls.css";
// The navigation column and the extensions surfaces: last, so the design overhaul wins over earlier layers without !important.
import "./nav.css";
