// The checkout opener behind the Stripe and PayPal buttons (frontend/src/checkout-redirect.js): it never leaves the buttons busy, says
// what to do when checkout can't open, and keeps one PayPal attempt per amount so a retry can't create a second order.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHECKOUT_NAVIGATION_GRACE_MS, CHECKOUT_STATUS_UNKNOWN_MESSAGE, PAYPAL_ATTEMPT_REUSE_MS, checkoutErrorMessage, checkoutRequestSignal, forgetPayPalCreditAttempt,
  onPageRestored, openCheckoutPage, paypalCreditAttempt,
} from "../frontend/src/checkout-redirect.js";

function fakeWindow() {
  const listeners = new Map(); const timers = new Map(); let next = 1;
  return {
    assigned: [], document: { visibilityState: "visible" },
    location: { assign(url) { this.win.assigned.push(url); } },
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)); },
    dispatch(type, event = {}) { (listeners.get(type) ?? []).forEach((fn) => fn(event)); },
    listening(type) { return (listeners.get(type) ?? []).length; },
    setTimeout(fn, ms) { const id = next++; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    runTimers() { const due = [...timers.values()]; timers.clear(); due.forEach((t) => t.fn()); return due.map((t) => t.ms); },
  };
}
const windowFor = () => { const win = fakeWindow(); win.location.win = win; return win; };
function memoryStorage() { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) }; }

test("a payment page that never opens gives the buttons back after the grace period", () => {
  const win = windowFor(); let stalled = 0;
  openCheckoutPage("https://www.sandbox.paypal.com/checkoutnow?token=X", { win, onStalled: () => { stalled += 1; } });
  assert.deepEqual(win.assigned, ["https://www.sandbox.paypal.com/checkoutnow?token=X"]);
  assert.deepEqual(win.runTimers(), [CHECKOUT_NAVIGATION_GRACE_MS]);
  assert.equal(stalled, 1);
  assert.equal(win.listening("pagehide"), 0);
});

test("leaving for the payment page, a hidden tab, or a cancelled watch never reports a stall", () => {
  let stalled = 0; const onStalled = () => { stalled += 1; };
  const left = windowFor(); openCheckoutPage("https://pay.example/a", { win: left, onStalled }); left.dispatch("pagehide"); left.runTimers();
  const hidden = windowFor(); hidden.document.visibilityState = "hidden"; openCheckoutPage("https://pay.example/b", { win: hidden, onStalled }); hidden.runTimers();
  const cancelled = windowFor(); const stop = openCheckoutPage("https://pay.example/c", { win: cancelled, onStalled }); stop();
  assert.deepEqual(cancelled.runTimers(), []);
  assert.equal(cancelled.listening("pagehide"), 0);
  assert.equal(stalled, 0);
});

test("coming Back from the payment page (back/forward cache) resets the buttons; an ordinary load does not", () => {
  const win = windowFor(); let restored = 0;
  const stop = onPageRestored(() => { restored += 1; }, win);
  win.dispatch("pageshow", { persisted: false });
  win.dispatch("pageshow", { persisted: true });
  stop(); win.dispatch("pageshow", { persisted: true });
  assert.equal(restored, 1);
});

test("failed and timed-out checkout requests say what happened and what to do", () => {
  // The outcome of a timed-out or dropped request is unknown, so the message must not promise nothing was charged and must send the
  // person to their billing status before a retry.
  for (const err of [
    Object.assign(new Error("signal timed out"), { name: "TimeoutError" }),
    Object.assign(new Error("aborted"), { name: "AbortError" }),
    Object.assign(new Error("x"), { code: "network-error" }),
  ]) {
    const message = checkoutErrorMessage(err);
    assert.doesNotMatch(message, /not charged/i, err.name);
    assert.match(message, /couldn't confirm whether your checkout went through\. Before trying again, check your billing status/i, err.name);
  }
  assert.equal(checkoutErrorMessage(Object.assign(new Error("x"), { name: "TimeoutError" })), CHECKOUT_STATUS_UNKNOWN_MESSAGE);
  assert.match(checkoutErrorMessage(Object.assign(new Error("x"), { code: "network-error" })), /^Couldn't reach VibhavOS\. Check your connection\./);
  assert.equal(checkoutErrorMessage(new Error("PayPal checkout is currently unavailable.")), "PayPal checkout is currently unavailable.");
  assert.match(checkoutErrorMessage({}), /not charged/);
  const signal = checkoutRequestSignal(5);
  assert.equal(signal instanceof AbortSignal, true);
});

test("a retry for the same amount reuses the PayPal attempt; another amount, an expired or forgotten attempt starts a new one", () => {
  const storage = memoryStorage(); let n = 0; const newId = () => `00000000-0000-4000-8000-00000000000${++n}`;
  const first = paypalCreditAttempt(10, { storage, now: 1_000, newId });
  assert.equal(paypalCreditAttempt(10, { storage, now: 2_000, newId }), first);
  const other = paypalCreditAttempt(25, { storage, now: 3_000, newId });
  assert.notEqual(other, first);
  assert.notEqual(paypalCreditAttempt(25, { storage, now: 3_000 + PAYPAL_ATTEMPT_REUSE_MS, newId }), other);
  const kept = paypalCreditAttempt(25, { storage, now: 4_000 + PAYPAL_ATTEMPT_REUSE_MS, newId });
  forgetPayPalCreditAttempt(storage);
  assert.notEqual(paypalCreditAttempt(25, { storage, now: 5_000 + PAYPAL_ATTEMPT_REUSE_MS, newId }), kept);
  const broken = memoryStorage(); broken.setItem("vibhavgpt-paypal-credit-attempt", "{not json");
  assert.match(paypalCreditAttempt(10, { storage: broken, newId }), /^0{8}-/);
});
