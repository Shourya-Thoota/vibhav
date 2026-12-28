// Max's price changes (owner approval): new subscriptions are $49.99 a month (2026-11-15) and $499.99 a year (2026-12-06). Subscriptions
// on earlier prices ($50 / $500, then $499.90 a year) keep them. A price whose key moved on is recognised by its listed, verified id.
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real-at-least-32-chars";
const { billedTier, priceLookupKeyOf, LEGACY_PRICE_LOOKUP_KEYS } = await import("../src/billing/service.js");

const sub = (price) => ({ items: { data: [{ price }] } });

test("a subscription on Max's first prices is still Max, monthly and yearly, after their lookup keys moved", () => {
  assert.equal(billedTier(sub({ id: "price_1UZK0mEvJtB4KP3epmg81zGY", lookup_key: null, unit_amount: 5000 })), "max");
  assert.equal(billedTier(sub({ id: "price_1UZK0mEvJtB4KP3epTXokRWc", lookup_key: null, unit_amount: 50000 })), "max");
  assert.equal(priceLookupKeyOf({ id: "price_1UZK0mEvJtB4KP3epTXokRWc" }), "vibhavgpt_max_yearly", "so a plan change knows its interval");
  assert.equal(LEGACY_PRICE_LOOKUP_KEYS.size, 4);
});

test("a new price carries its own lookup key; an unknown price is no plan", () => {
  assert.equal(billedTier(sub({ id: "price_new_monthly", lookup_key: "vibhavgpt_max_monthly", unit_amount: 4999 })), "max");
  assert.equal(billedTier(sub({ id: "price_new_yearly", lookup_key: "vibhavgpt_max_yearly", unit_amount: 49999 })), "max");
  assert.equal(billedTier(sub({ id: "price_unknown", lookup_key: null })), null);
  assert.equal(priceLookupKeyOf(null), "");
});

test("a price is Max only by its lookup key or a listed id, never by its amount", () => {
  // The $499.90 annual price: while it carries the yearly key (until the owner moves the key to $499.99), the key decides.
  const agreed = { id: "price_max_yearly_49990", lookup_key: "vibhavgpt_max_yearly", unit_amount: 49990, currency: "usd", recurring: { interval: "year", interval_count: 1 } };
  assert.equal(billedTier(sub(agreed)), "max");
  assert.equal(priceLookupKeyOf(agreed), "vibhavgpt_max_yearly");
  // With no key and an id that is not listed, the amount alone does not make it Max. (The real $499.90 price is listed by its id:
  // the next test.)
  assert.equal(billedTier(sub({ ...agreed, lookup_key: null })), null);
  assert.equal(priceLookupKeyOf({ ...agreed, lookup_key: null }), "");
});

// The live $499.90 annual price, as read from Stripe (read-only, 2026-12-08).
const MAX_YEARLY_49990 = { id: "price_1Uc88kEvJtB4KP3eJGGcAqrg", object: "price", product: "prod_VaV0bgd4CovgW0", active: true, type: "recurring", currency: "usd", unit_amount: 49990, recurring: { interval: "year", interval_count: 1 } };

test("the $499.90 annual price is Max annual today, by its lookup key, and stays Max annual by its id once the key moves on", () => {
  assert.equal(LEGACY_PRICE_LOOKUP_KEYS.get("price_1Uc88kEvJtB4KP3eJGGcAqrg"), "vibhavgpt_max_yearly");
  // Today: it holds the key.
  assert.equal(billedTier(sub({ ...MAX_YEARLY_49990, lookup_key: "vibhavgpt_max_yearly" })), "max");
  assert.equal(priceLookupKeyOf({ ...MAX_YEARLY_49990, lookup_key: "vibhavgpt_max_yearly" }), "vibhavgpt_max_yearly");
  // After the key moves to $499.99: no key, still Max, still yearly (so a plan change keeps the interval), archived or not.
  for (const price of [{ ...MAX_YEARLY_49990, lookup_key: null }, { ...MAX_YEARLY_49990, lookup_key: null, active: false }]) {
    assert.equal(billedTier(sub(price)), "max");
    assert.equal(priceLookupKeyOf(price), "vibhavgpt_max_yearly");
  }
  // Only that id: the same amount on another id is not recognised by amount.
  assert.equal(billedTier(sub({ ...MAX_YEARLY_49990, id: "price_other_49990", lookup_key: null })), null);
});

// The live $499.99 annual price, created with no lookup key (verified 2026-12-08).
const MAX_YEARLY_49999 = { id: "price_1UkX39EvJtB4KP3eyMCJx3XO", object: "price", product: "prod_VaV0bgd4CovgW0", active: true, type: "recurring", currency: "usd", unit_amount: 49999, recurring: { interval: "year", interval_count: 1 } };

test("both annual prices are Max annual wherever the yearly key sits: before the move, after it, and after a rollback", () => {
  assert.equal(LEGACY_PRICE_LOOKUP_KEYS.get("price_1UkX39EvJtB4KP3eyMCJx3XO"), "vibhavgpt_max_yearly");
  const states = {
    "before the move (the key on $499.90)": [{ ...MAX_YEARLY_49990, lookup_key: "vibhavgpt_max_yearly" }, { ...MAX_YEARLY_49999, lookup_key: null }],
    "after the move (the key on $499.99)": [{ ...MAX_YEARLY_49990, lookup_key: null }, { ...MAX_YEARLY_49999, lookup_key: "vibhavgpt_max_yearly" }],
    "after a rollback (the key back on $499.90, $499.99 archived)": [{ ...MAX_YEARLY_49990, lookup_key: "vibhavgpt_max_yearly" }, { ...MAX_YEARLY_49999, lookup_key: null, active: false }],
  };
  for (const [when, prices] of Object.entries(states)) {
    for (const price of prices) {
      assert.equal(billedTier(sub(price)), "max", `${when}: ${price.unit_amount}`);
      assert.equal(priceLookupKeyOf(price), "vibhavgpt_max_yearly", `${when}: ${price.unit_amount} stays yearly`);
    }
  }
});
