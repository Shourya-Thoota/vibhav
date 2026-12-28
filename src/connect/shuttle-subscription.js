import {
  COMPLIMENTARY_SUBSCRIPTION,
  isCompPlanEmail,
  paidPlanIsCurrent,
} from "../billing/comp-accounts.js";
import { rowMayGrant } from "../billing/plan-source.js";

// The plans Shuttle shows. A legacy "paid" row is the old Pro plan.
export const SHUTTLE_PAID_PLANS = new Set(["plus", "pro", "max"]);
export const LEGACY_PAID_TIER = "paid";
export const LEGACY_PAID_PLAN = "pro";
// Sources that settle a real payment before a row may report an active paid
// plan. "internal" is granted access, not a payment, so it is not here.
export const PAID_SOURCES = new Set(["stripe", "paypal", "google_play"]);

const asIso = (value) => (value ? new Date(value).toISOString() : null);

/**
 * Turn the stored subscription row and the account's complimentary status
 * into the plan Shuttle shows. Plan information only comes from this server;
 * Shuttle never sends a plan.
 *
 * The row is selected as:
 *   tier, status, current_period_ends_at,
 *   billing_source, provider_purchase_token_hash
 *
 * A complementary account is always Max. A current paid row wins for everyone
 * else. An expired, canceled or unverified row is Free.
 */
export function shuttleSubscriptionFor({ row, user, now = new Date() } = {}) {
  if (isCompPlanEmail(user?.email)) {
    return {
      paid: true,
      plan: COMPLIMENTARY_SUBSCRIPTION.tier,
      raw_plan: COMPLIMENTARY_SUBSCRIPTION.tier,
      subscription_status: COMPLIMENTARY_SUBSCRIPTION.status,
      is_trial: false,
      // Complimentary access is a grant, not a subscription payment.
      first_payment_verified: false,
      current_period_end: null,
      plan_source: COMPLIMENTARY_SUBSCRIPTION.billingSource,
    };
  }

  const current = row
    ? {
        billingSource: row.billing_source ?? "stripe",
        providerPurchaseTokenHash: row.provider_purchase_token_hash ?? null,
        tier: String(row.tier || "free").toLowerCase(),
        status: String(row.status || "inactive").toLowerCase(),
        currentPeriodEndsAt: row.current_period_ends_at ?? null,
      }
    : null;

  const rowIsCurrent =
    Boolean(current) &&
    rowMayGrant(current, now) &&
    paidPlanIsCurrent(current, now);

  // An active row (not a trial) from a paying source follows a verified,
  // nonzero subscription payment for this account. Shuttle uses this as extra
  // evidence beside the current paid entitlement, so a trial or Free account
  // must never report it.
  const firstPaymentVerified =
    Boolean(current) &&
    rowIsCurrent &&
    current.status === "active" &&
    PAID_SOURCES.has(current.billingSource);

  if (rowIsCurrent && SHUTTLE_PAID_PLANS.has(current.tier)) {
    return {
      paid: true,
      plan: current.tier,
      raw_plan: current.tier,
      subscription_status: current.status,
      is_trial: current.status === "trialing",
      first_payment_verified: firstPaymentVerified,
      current_period_end: asIso(current.currentPeriodEndsAt),
      plan_source: current.billingSource,
    };
  }

  if (rowIsCurrent && current.tier === LEGACY_PAID_TIER) {
    return {
      paid: true,
      plan: LEGACY_PAID_PLAN,
      raw_plan: LEGACY_PAID_TIER,
      subscription_status: current.status,
      is_trial: current.status === "trialing",
      first_payment_verified: firstPaymentVerified,
      current_period_end: asIso(current.currentPeriodEndsAt),
      plan_source: current.billingSource,
    };
  }

  const rawStatus = current?.status || "inactive";
  // An active paid row whose period ended is no longer an active plan.
  const displayStatus =
    ["active", "trialing"].includes(rawStatus) && !rowIsCurrent
      ? "inactive"
      : rawStatus;

  return {
    paid: false,
    plan: "free",
    raw_plan: current?.tier || "free",
    subscription_status: displayStatus,
    is_trial: false,
    first_payment_verified: false,
    current_period_end: asIso(current?.currentPeriodEndsAt),
    plan_source: "none",
  };
}
