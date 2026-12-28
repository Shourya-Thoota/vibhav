// Where the public homepage lives, and the addresses it replaced (2026-11-22: the cave design became the homepage).
//
// One list for every server that routes the site: the Vite dev and preview servers (vite.config.js) and the test fixture server
// (scripts/design-capture.mjs) import it, and test/home-routes.test.js checks that production's Caddyfile says the same.
//   * / serves HOME_DOCUMENT, with or without ordinary query parameters (UTM tags, ad click ids, ?ref=…). A / that carries one of
//     APP_QUERY_KEYS is left to the app shell, which still reads sign-in callbacks, billing returns and older deep links there
//     (2026-12-05: before this, any query string at all, even ?utm_source=…, opened the app's sign-in screen instead of the homepage).
//   * The old homepage and the preview's own address redirect permanently to /, keeping the query string. Only these page addresses
//     redirect: files under /home/ (the showcase artwork) and /ice-preview/ (story images) are still served where they are.

/** The built homepage document, relative to dist/ (the cave page's own build entry). */
export const HOME_DOCUMENT = "ice-preview/index.html";

/** Page addresses that now redirect to / with a 301. */
export const RETIRED_HOME_PATHS = Object.freeze(["/home", "/home/", "/home/index.html", "/ice-preview", "/ice-preview/", "/ice-preview/index.html"]);

/** Where a retired homepage address goes ("/" plus its query string), or null when the path is not one of them. */
export function homeRedirectTarget(pathname, query = "") {
  if (!RETIRED_HOME_PATHS.includes(pathname)) return null;
  const q = String(query ?? "").replace(/^\?/, "");
  return q ? `/?${q}` : "/";
}

/**
 * Query keys that belong to the app at /: when any of them is present, / is the app shell, not the homepage. Every key here is
 * either sent to / by something outside the page or read by the app shell when it opens at /:
 *   billing            the Stripe billing portal's return (src/billing/service.js: /?billing=return)
 *   upgraded, credits  checkout returns in older links (now /account?…), still read by the app
 *   reset-password     the password-reset email (src/email/service.js: /?reset-password=true)
 *   error, error_description
 *                      a failed social sign-in (Better Auth's error redirects, the desktop app's ?error=…)
 *   twoFactor, twoFactorRequired, twoFactorMethods
 *                      the OAuth two-factor gate, which falls back to the bare origin (src/auth.js)
 *   mode               ?mode=signup opens the sign-up form
 *   conversation, delete-account, page, tab, toolkit, connector
 *                      app deep links: a chat, Settings' delete-account section, Extensions and its connector returns
 *   code, state, token generic sign-in and connection callback parameters, kept on the app in case any provider returns to /
 * The production Caddyfile lists the same keys (test/home-routes.test.js compares them).
 */
export const APP_QUERY_KEYS = Object.freeze([
  "billing", "upgraded", "credits", "reset-password", "error", "error_description", "twoFactor", "twoFactorRequired", "twoFactorMethods",
  "mode", "conversation", "delete-account", "page", "tab", "toolkit", "connector", "code", "state", "token",
]);

/** Whether a request to / carries a query key the app reads there. */
export function hasAppQuery(query = "") {
  const params = new URLSearchParams(String(query ?? "").replace(/^\?/, ""));
  return APP_QUERY_KEYS.some((key) => params.has(key));
}

/** Whether a request is a visit to the homepage: exactly /, with no query key that belongs to the app. */
export const isHomeRoot = (pathname, query = "") => pathname === "/" && !hasAppQuery(query);
