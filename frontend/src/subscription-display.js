export function subscriptionSummary(subscription) {
  if (!subscription) return { plan: "Free", status: "No subscription", provider: null };
  const labels = { free: "Free", plus: "Plus", pro: "Pro", paid: "Pro" };
  return {
    plan: labels[subscription.tier] ?? "Free",
    status: subscription.cancelAtPeriodEnd ? "Cancellation scheduled" : subscription.status.replaceAll("_", " "),
    provider: !subscription.billingSource || ["stripe", "paypal"].includes(subscription.billingSource) ? "Web billing" : "Android app",
  };
}
