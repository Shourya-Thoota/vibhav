// VibhavGPT's social accounts, and the one way they are shown (2026-11-26, owner list).
//
// The eight accounts are the full list, with these exact addresses; nothing else links to a social profile. Every place that shows them
// takes them from here: the shared footer (site-footer.js, on the React pages, the static pages and the homepage) renders socialLinksMarkup,
// and the Sources page's Social section (sourcesSocialHtml) lists the same accounts with the same marks. Do not add or guess others.
//
// The marks are each platform's current official mark (the Reddit Snoo, the X logo, the Instagram glyph, the Threads "@", and the current
// Facebook and YouTube marks), copied from the simple-icons package under CC0 1.0 into frontend/src/social-icons/ (see its README). Each is
// one 24 x 24 path drawn in currentColor, so it is monochrome and follows the theme, at one size everywhere. Never hotlinked.

export const SOCIAL_ACCOUNTS = Object.freeze([
  Object.freeze({ id: "reddit", label: "Reddit", href: "https://www.reddit.com/user/VibhavGPT/", handle: "u/VibhavGPT" }),
  Object.freeze({ id: "x", label: "X", href: "https://x.com/vibhavgpt", handle: "@vibhavgpt" }),
  Object.freeze({ id: "instagram", label: "Instagram", href: "https://www.instagram.com/vibhavgpt.ai", handle: "@vibhavgpt.ai" }),
  Object.freeze({ id: "threads", label: "Threads", href: "https://www.threads.com/@vibhavgpt.ai", handle: "@vibhavgpt.ai" }),
  Object.freeze({ id: "bluesky", label: "Bluesky", href: "https://bsky.app/profile/vibhavgpt.bsky.social", handle: "@vibhavgpt.bsky.social" }),
  Object.freeze({ id: "facebook", label: "Facebook", href: "https://facebook.com/vibhavgpt", handle: "vibhavgpt" }),
  Object.freeze({ id: "youtube", label: "YouTube", href: "https://youtube.com/@vibhavthoota", handle: "@vibhavthoota" }),
  Object.freeze({ id: "github", label: "GitHub", href: "https://github.com/Shourya-Thoota/vibhavos", handle: "Shourya-Thoota/vibhavos" }),
]);

/** The accessible name of an account's link: "VibhavOS on Reddit (opens in a new tab)". */
export const socialLinkName = (account) => `VibhavOS on ${account.label} (opens in a new tab)`;

/** The SVG path of each mark, exactly as in frontend/src/social-icons/<id>.svg. */
export const SOCIAL_MARK_PATHS = Object.freeze({
  reddit: "M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z",
  x: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z",
  instagram: "M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077",
  threads: "M18.263 11.097c-.03-3.486-1.92-5.586-5.111-5.586-2.13 0-3.922.963-4.863 2.499l2.062 1.438c.535-.843 1.272-1.543 2.628-1.543 1.528 0 2.318.85 2.544 2.431a15 15 0 0 0-2.236-.173c-4.125 0-6.068 1.867-6.068 4.336s1.943 3.99 4.804 3.99c3.139 0 5.013-2.115 5.781-4.735.798.361 1.348 1.204 1.348 2.47 0 3.387-3.907 5.232-7.22 5.232-4.885 0-8.077-3.207-8.077-8.424 0-6.392 4.223-10.487 9.9-10.487 3.808 0 5.69 1.671 6.97 3.914l2.108-1.475C21.44 2.078 18.331 0 13.663 0 6.227 0 1.168 5.277 1.168 12.934c0 7 4.953 11.066 10.856 11.066 4.878 0 9.809-2.846 9.809-7.716 0-2.545-1.46-4.231-3.569-5.187m-6.33 4.855c-1.077 0-2.026-.512-2.026-1.453 0-1.483 1.822-1.934 3.606-1.934.678 0 1.34.045 1.927.173-.422 1.927-1.671 3.215-3.508 3.214Z",
  bluesky: "M5.202 2.857C7.954 4.922 10.913 9.11 12 11.358c1.087-2.247 4.046-6.436 6.798-8.501C20.783 1.366 24 .213 24 3.883c0 .732-.42 6.156-.667 7.037-.856 3.061-3.978 3.842-6.755 3.37 4.854.826 6.089 3.562 3.422 6.299-5.065 5.196-7.28-1.304-7.847-2.97-.104-.305-.152-.448-.153-.327 0-.121-.05.022-.153.327-.568 1.666-2.782 8.166-7.847 2.97-2.667-2.737-1.432-5.473 3.422-6.3-2.777.473-5.899-.308-6.755-3.369C.42 10.04 0 4.615 0 3.883c0-3.67 3.217-2.517 5.202-1.026",
  facebook: "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z",
  youtube: "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
  github: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
});
const mark = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
/** Each mark as inline SVG markup: 18px, filled in the text colour, hidden from screen readers (the link's name says the platform). */
export const SOCIAL_MARKS = Object.freeze(Object.fromEntries(Object.entries(SOCIAL_MARK_PATHS).map(([id, d]) => [id, mark(d)])));

const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The one SocialLinks list, as markup (static pages have no build step, so the React pages render this same string through
 * components/SocialLinks.jsx). A <ul> of links, each opening in a new tab with rel="noopener noreferrer", named "VibhavGPT on <platform>
 * (opens in a new tab)", with the mark and the platform's name. Its size, colour and 44px touch target come from site-footer.css.
 */
export function socialLinksMarkup({ className = "social-links" } = {}) {
  const items = SOCIAL_ACCOUNTS.map((account) => `<li><a class="social-links__link" href="${account.href}" target="_blank" rel="noopener noreferrer" aria-label="${escape(socialLinkName(account))}">${SOCIAL_MARKS[account.id]}<span class="social-links__label">${escape(account.label)}</span></a></li>`).join("");
  return `<ul class="${escape(className)}">${items}</ul>`;
}

// The Sources page's Social section: the same accounts and marks, as rows that also show each handle.
const NOTES = Object.freeze({
  reddit: "VibhavOS on Reddit",
  x: "VibhavOS on X",
  instagram: "VibhavOS on Instagram",
  threads: "VibhavOS on Threads",
  bluesky: "VibhavOS on Bluesky",
  facebook: "VibhavOS on Facebook",
  youtube: "The channel of Vibhav Thoota",
  github: "VibhavOS's public source code",
});
export const SOURCES_SOCIAL = Object.freeze(SOCIAL_ACCOUNTS.map((account) => Object.freeze({ ...account, note: NOTES[account.id], icon: SOCIAL_MARKS[account.id] })));

const ARROW = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>';

/** The Sources page's Social section, as the static page carries it (test/apps-pages.test.js checks the page against it). */
export function sourcesSocialHtml(indent = "") {
  const rows = SOURCES_SOCIAL.map((link) => [
    `${indent}    <li>`,
    `${indent}      <a class="src-row src-row--social" href="${link.href}" target="_blank" rel="noopener noreferrer">`,
    `${indent}        <span class="src-row__icon" aria-hidden="true">${link.icon}</span>`,
    `${indent}        <span class="src-row__main"><strong>${link.label}</strong><span>${link.handle}</span><small>${link.note}</small></span>`,
    `${indent}        ${ARROW}`,
    `${indent}        <span class="sr-only">(opens in a new tab)</span>`,
    `${indent}      </a>`,
    `${indent}    </li>`,
  ].join("\n")).join("\n");
  return [
    `${indent}<section class="src-section rise" style="--i: 3" aria-labelledby="social-title">`,
    `${indent}  <h2 id="social-title" class="src-section__title">Social</h2>`,
    `${indent}  <ul class="src-list src-list--social">`,
    rows,
    `${indent}  </ul>`,
    `${indent}</section>`,
  ].join("\n");
}
