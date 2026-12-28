// Usage credit packs (2026-11-27): the four preset amounts on the Usage screen, each optionally sold through a Stripe price made for it.
//
// Until now every credit checkout built its price on the fly (price_data: the amount the person chose, in USD), and that stays the
// fallback, so nothing changes until the owner creates the prices. To sell a preset through a fixed Stripe price, set its variable to that
// price's id (STRIPE_USAGE_CREDITS_PACK_5, _10, _20, _50). A configured price is used only after Stripe confirms it is active, one-time,
// in USD and exactly the pack's amount; anything else (unset, mistyped, archived, a different amount, Stripe unreachable) falls back to the
// built price, so a wrong id can never charge a different amount from the one shown. Custom amounts always use the built price.
//
// Whichever price is used, the credits granted come from the server's own calculation (creditsForCents), carried in the session metadata,
// never from the price, and the webhook grants them once per checkout session (see grantCreditPurchase).
import { CREDIT_PURCHASE, creditsForCents } from "../../frontend/src/flex-credits.js";

export const USAGE_CREDIT_PACKS = Object.freeze(CREDIT_PURCHASE.presets.map((dollars) => Object.freeze({
  id: `usage_credits_${dollars}`,
  dollars,
  cents: dollars * 100,
  credits: creditsForCents(dollars * 100),
  priceEnv: `STRIPE_USAGE_CREDITS_PACK_${dollars}`,
})));

export const packForCents = (cents) => USAGE_CREDIT_PACKS.find((pack) => pack.cents === Number(cents)) ?? null;

/** The configured Stripe price id for a pack, or null. Only a value that looks like a Stripe price id counts. */
export function configuredPackPriceId(pack, env = process.env) {
  const value = pack ? env?.[pack.priceEnv]?.trim() : "";
  return value && /^price_[A-Za-z0-9]+$/.test(value) ? value : null;
}

/** The checkout line item the server builds itself: the exact amount, in USD, named for what it buys. */
export function builtLineItem({ cents, credits }) {
  return {
    quantity: 1,
    price_data: {
      currency: "usd",
      unit_amount: cents,
      product_data: { name: `VibhavOS usage credits (${credits})` },
    },
  };
}

/**
 * The line item for a credit checkout: a configured pack price when Stripe confirms it matches the amount exactly, otherwise the built
 * price. Returns { lineItem, source: "pack_price" | "built_price", packId }.
 */
export async function usageCreditLineItem({ cents, credits }, { stripe, env = process.env, onMismatch = () => {} } = {}) {
  const pack = packForCents(cents);
  const priceId = configuredPackPriceId(pack, env);
  if (pack && priceId && stripe?.prices?.retrieve) {
    try {
      const price = await stripe.prices.retrieve(priceId);
      const matches = price?.active === true && price?.type === "one_time" && price?.currency === "usd" && price?.unit_amount === cents;
      if (matches) return { lineItem: { price: priceId, quantity: 1 }, source: "pack_price", packId: pack.id };
      onMismatch({ packId: pack.id, priceEnv: pack.priceEnv, reason: "price_does_not_match_pack" });
    } catch {
      onMismatch({ packId: pack.id, priceEnv: pack.priceEnv, reason: "price_unavailable" });
    }
  }
  return { lineItem: builtLineItem({ cents, credits }), source: "built_price", packId: pack?.id ?? null };
}
