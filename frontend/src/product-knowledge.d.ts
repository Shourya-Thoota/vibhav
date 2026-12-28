// product-knowledge.js is plain JavaScript; this is what the entrance's TypeScript needs from it.
export type Plan = { id: string; name: string; monthly: string; yearly: string; description: string; features: string[] };
export function productKnowledgeFor(creditsMode?: string | null): { plans: Plan[] };
