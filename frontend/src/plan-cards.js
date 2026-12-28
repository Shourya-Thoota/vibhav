// What the plan cards on /pricing (App.jsx) and on the entrance (ice-preview) both say, so the two cannot differ.

// Matches checkout (src/billing/service.js): the trial applies to an account's first subscription, on any paid plan.
export const TRIAL_LINE = "7-day free trial on your first subscription";

// A plan's list shows what it adds: a line a lower plan already has is not repeated.
export const addedFeatures = (plans, index) => plans[index].features.filter((feature) => !plans.slice(0, index).some((lower) => lower.features.includes(feature)));
