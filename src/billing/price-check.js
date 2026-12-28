// What a price must be for a checkout to send a person to pay it. Pure, so the server and the owner-run verifier apply the same rule.
//
// Plans are sold in US dollars, as a recurring price billed every one month or every one year, under our own lookup key. A price that is
// archived, in another currency, one-time, on another interval, or for another plan is a configuration slip, never something to charge.

export function planPriceProblem(price, priceLookupKey) {
  if (!price || typeof price !== "object") return "missing";
  if (price.active !== true) return "inactive";
  if (price.type !== "recurring") return "not-recurring";
  if (price.currency !== "usd") return "wrong-currency";
  const interval = String(priceLookupKey ?? "").endsWith("_yearly") ? "year" : "month";
  if (price.recurring?.interval !== interval || (price.recurring?.interval_count ?? 1) !== 1) return "wrong-interval";
  if (price.lookup_key !== priceLookupKey) return "wrong-plan";
  return null;
}

// The approved Max amounts in cents. Only the owner-run verifier compares these: checkout itself does not refuse a price for its amount, so
// a deliberate, reviewed price change in Stripe never blocks anyone from paying.
// Approved by the owner: $49.99 a month (2026-11-15) and $499.99 a year (2026-12-06, was $499.90), for new subscriptions. The first prices
// were $50 and $500. Existing subscriptions keep the price they agreed to (billing/service.js, LEGACY_PRICE_LOOKUP_KEYS).
export const APPROVED_MAX_PRICES = Object.freeze({
  vibhavgpt_max_monthly: 4999,
  vibhavgpt_max_yearly: 49999,
});

// Max's first prices ($50 a month, $500 a year). On 2026-11-15 their lookup keys moved to the $49.99 and $499.90 prices, so new checkouts
// charge those; a subscription already on a first price keeps it (Stripe never moves it), and is still known as Max, by its id, for
// webhooks, the account page and plan changes.
// The $499.90 annual price (verified read-only in live Stripe, 2026-12-08: USD, yearly, 49,990 cents, on the Max product, holding
// vibhavgpt_max_yearly today) is listed ahead of the move to $499.99, so that this mapping is deployed before its lookup key moves on
// and a subscription already on $499.90 stays Max. While it still holds the key, the key decides and this entry changes nothing.
export const LEGACY_PRICE_LOOKUP_KEYS = Object.freeze(new Map([
  ["price_1UZK0mEvJtB4KP3epmg81zGY", "vibhavgpt_max_monthly"],
  ["price_1UZK0mEvJtB4KP3epTXokRWc", "vibhavgpt_max_yearly"],
  ["price_1Uc88kEvJtB4KP3eJGGcAqrg", "vibhavgpt_max_yearly"],
  // The $499.99 annual price (created 2026-12-08 with no lookup key; verified: USD, yearly, 49,999 cents, on the Max product). Listed
  // before the key moves to it, so whichever of the two annual prices holds the key, the other is still known as Max annual: a rollback
  // that moves the key back to $499.90 leaves anyone who subscribed at $499.99 on Max (docs/operations/max-annual-price-migration.md).
  ["price_1UkX39EvJtB4KP3eyMCJx3XO", "vibhavgpt_max_yearly"],
]));
