// Starting a hosted checkout (Stripe or PayPal) without ever leaving the buttons stuck on "Opening checkout…". The request to our API
// has a deadline, and once the payment page is requested the screen gives the buttons back if this page is still showing a few
// seconds later (the browser refused or dropped the navigation, or the person came Back to it), with a direct link to the page.

export const CHECKOUT_REQUEST_TIMEOUT_MS = 20_000;
export const CHECKOUT_NAVIGATION_GRACE_MS = 8_000;
// PayPal keeps an unapproved order for a few hours; the server reuses a pending attempt, so a retry within this window opens the
// same order instead of creating another.
export const PAYPAL_ATTEMPT_REUSE_MS = 30 * 60_000;
const ATTEMPT_KEY = "vibhavgpt-paypal-credit-attempt";

export function checkoutRequestSignal(ms = CHECKOUT_REQUEST_TIMEOUT_MS) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

// What a failed checkout request tells the person: never a bare technical error, always what to do next. When the request timed out
// or the connection dropped, the server may still have acted on it (a plan change can charge a saved payment method at once), so
// the message never claims nothing happened: it asks the person to check their billing status before trying again.
export const CHECKOUT_STATUS_UNKNOWN_MESSAGE =
  "We couldn't confirm whether your checkout went through. Before trying again, check your billing status in Settings → Billing & Usage.";
export function checkoutErrorMessage(error, fallback = "Checkout could not be started. You were not charged. Please try again.") {
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return CHECKOUT_STATUS_UNKNOWN_MESSAGE;
  if (error?.code === "network-error") return `Couldn't reach VibhavOS. Check your connection. ${CHECKOUT_STATUS_UNKNOWN_MESSAGE}`;
  return (typeof error?.message === "string" && error.message) || fallback;
}

// Sends the browser to the payment page. If this page is still the one showing after the grace period, onStalled runs so the caller
// can give the buttons back and offer the link. Returns a function that cancels the watch.
export function openCheckoutPage(url, { onStalled, graceMs = CHECKOUT_NAVIGATION_GRACE_MS, win = window } = {}) {
  let left = false;
  const leaving = () => { left = true; };
  win.addEventListener("pagehide", leaving);
  const timer = win.setTimeout(() => {
    win.removeEventListener("pagehide", leaving);
    if (!left && win.document?.visibilityState !== "hidden") onStalled?.();
  }, graceMs);
  win.location.assign(url);
  return () => { win.clearTimeout(timer); win.removeEventListener("pagehide", leaving); };
}

// Calls onRestore when the page comes back from the browser's back/forward cache (Back from the payment page), where React state
// would otherwise still say a checkout is opening.
export function onPageRestored(onRestore, win = window) {
  const handler = (event) => { if (event.persisted) onRestore(); };
  win.addEventListener("pageshow", handler);
  return () => win.removeEventListener("pageshow", handler);
}

// One PayPal attempt per amount, kept for the tab, so pressing the button again (or reloading after a stuck page) reuses the order
// the server already created rather than opening a second one.
export function paypalCreditAttempt(amount, { storage = globalThis.sessionStorage, now = Date.now(), newId = () => crypto.randomUUID() } = {}) {
  let saved = null;
  try { saved = JSON.parse(storage?.getItem(ATTEMPT_KEY) ?? "null"); } catch { saved = null; }
  if (saved && saved.amount === amount && typeof saved.id === "string" && now - saved.at < PAYPAL_ATTEMPT_REUSE_MS) return saved.id;
  const id = newId();
  try { storage?.setItem(ATTEMPT_KEY, JSON.stringify({ amount, id, at: now })); } catch { /* private mode: a retry opens a new order */ }
  return id;
}

export function forgetPayPalCreditAttempt(storage = globalThis.sessionStorage) {
  try { storage?.removeItem(ATTEMPT_KEY); } catch { /* nothing kept */ }
}
