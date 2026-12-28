// social-links.js is plain JavaScript (the static pages' sync script and the build read it); this is what TypeScript needs from it.
export type SocialAccount = { id: string; label: string; href: string; handle: string };
export const SOCIAL_ACCOUNTS: readonly SocialAccount[];
export const SOCIAL_MARK_PATHS: Readonly<Record<string, string>>;
export const SOCIAL_MARKS: Readonly<Record<string, string>>;
export function socialLinkName(account: SocialAccount): string;
export function socialLinksMarkup(options?: { className?: string }): string;
export function sourcesSocialHtml(indent?: string): string;
