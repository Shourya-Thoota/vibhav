// public-pages.js is plain JavaScript; this is what the entrance's TypeScript needs from it.
export const PUBLIC_PAGES: Record<string, { label: string; title: string; description: string; faq?: string[][] }>;
export function pricingFaqFor(creditsMode?: string | null): string[][];
