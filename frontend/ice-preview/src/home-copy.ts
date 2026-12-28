// The logged-out entrance at / (2026-12-25). The interactive page (App.tsx) and the readable HTML the build writes into the page
// (frontend/scripts/home-static.js) both read these words, so the two cannot say different things. Plain data: no React, no browser API.
export const BRAND_NAME = "VibhavOS";
export const HEADLINE = "Chat, study and create.";
export const VALUE_PROP = "Private AI that never trains on your data.";
export const SIGN_IN = { label: "Sign in", href: "/login" };
export const CREATE_ACCOUNT = { label: "Create account", href: "/signup" };
export const PRIVACY_NOTE = "We never train on your chats or sell your data.";
export const PRIVACY_LINK = { label: "Privacy Policy", href: "/privacy" };
export const APPS = { label: "Get the apps", href: "/apps" };
// With script, the button under the card names the visitor's own system (app-platform.ts). There is no Mac app yet, so a Mac gets no
// link. iPhone, iPad and everything else keep APPS.
export const PLATFORM_APPS = {
  windows: { label: "Get the app", href: "/vibhavgpt-windows" },
  android: { label: "Get the app", href: "/android" },
  mac: { label: "App coming soon" },
};
// Sign-in providers that are announced before they are set up. Each becomes a working button once the server reports it.
export const SOON_PROVIDERS = ["microsoft", "discord"];
export const SOON = "Soon";
// The header, above everything: the public pages, then the two ways in.
export const NAV_LINKS = [
  { label: "Pricing", href: "/pricing" },
  { label: "Apps", href: "/apps" },
  { label: "Guarantee", href: "/guarantee" },
];
export const LOG_IN = { label: "Log in", href: "/login" };
export const TRY = { label: "Try VibhavOS", href: "/signup" };
// Below the first screen: the plans, then the questions people ask about them. The prices and feature lines come from
// product-knowledge.js and the answers from public-pages.js, the same words /pricing and /guarantee show.
export const PLANS_TITLE = "Explore plans";
export const PLANS_FOOTNOTE = { text: "Usage limits apply. Every limit is listed on the", link: { label: "pricing page", href: "/pricing" } };
export const FAQ_TITLE = "Frequently asked questions";
export const FAQ_QUESTIONS = [
  { page: "/pricing", question: "Can I change or cancel my plan?" },
  { page: "/pricing", question: "How do allowances reset?" },
  { page: "/guarantee", question: "Does no training mean my messages are never processed?" },
  { page: "/guarantee", question: "How can I keep a copy or leave the service?" },
];
// The sign-in page reads (and then forgets) the address typed here, so it is never put in a URL.
export const ENTRANCE_EMAIL_KEY = "vibhavgpt-entrance-email";
