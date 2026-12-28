import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { apiBase } from "./api-base";

const container = document.getElementById("root");
if (!container) throw new Error("#root is missing");
const root: HTMLElement = container;

// Signed-in visitors never see the entrance (2026-12-24): ask the session endpoint who is signed in first, and send a member straight
// into chat. It answers 200 with null for a visitor (no failed-request error in the console) and 200 with the user for a member.
// Only a signed-out visitor, a failed request or a slow API gets the entrance, so a visitor is never held on a blank page.
async function start(): Promise<void> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${apiBase()}/api/auth/get-session`, {
      credentials: "include",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (response.ok) {
      const data = await response.json().catch(() => null);
      if (data?.user) {
        location.replace("/app/chat");
        return;
      }
    }
  } catch {
    // Offline, blocked or too slow: show the entrance. Sign in and Create account still work from here.
  } finally {
    window.clearTimeout(timer);
  }
  createRoot(root).render(<StrictMode><App /></StrictMode>);
}

void start();
