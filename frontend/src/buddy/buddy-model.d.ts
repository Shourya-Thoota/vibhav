// buddy-model.js is plain JavaScript (the server imports it too); this is all the homepage's TypeScript needs from it.
export interface BuddyRecord {
  v: number;
  enabled: boolean;
  name: string;
  shape: "cloud" | "puff" | "bloom" | "blob" | "bean";
  color: string;
}

export const DEFAULT_BUDDY: Readonly<BuddyRecord>;
export const BUDDY_COLORS: readonly { id: string; label: string; hex: string }[];
export function normalizeBuddy(value: unknown): BuddyRecord;
export const BUDDY_NAME_NOT_ALLOWED: string;
export function buddyNameIssue(value: unknown): string;
