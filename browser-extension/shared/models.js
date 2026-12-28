// The VibhavGPT models the panel offers. Names, descriptions and plans match the website's picker (checked by a test); the server
// decides what a plan may use.
export const MODELS = Object.freeze([
  Object.freeze({ id: "lumen", name: "Lumen", plan: "free", description: "Fastest. Quick, clear answers for everyday questions." }),
  Object.freeze({ id: "vesper", name: "Vulcan", plan: "pro", description: "Deep reasoning for difficult problems. Works with your connected apps and reads images." }),
  Object.freeze({ id: "zenith", name: "Zenith", plan: "max", description: "Flagship. Our most capable model, for the hardest problems. Works with your connected apps and reads images." }),
]);

const RANK = { free: 0, plus: 1, pro: 2, paid: 2, max: 3 };
/** Whether a plan includes a model. Before the plan is known, nothing is marked as locked. */
export const planIncludes = (tier, model) => tier === null || (RANK[tier] ?? 0) >= RANK[model.plan];
export const PLAN_NEEDED = Object.freeze({ free: "", pro: "Pro", max: "Max" });
export const modelName = (id) => MODELS.find((model) => model.id === id)?.name ?? "Other model";
