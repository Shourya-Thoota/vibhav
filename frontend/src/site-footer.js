// The one public-site footer (Slice 6). Every public page shows exactly this markup: the React pages (Guarantee, Terms, Privacy,
// Pricing) render it through <SiteFooter />, and the static pages carry the same string between <!-- site-footer:start --> and
// <!-- site-footer:end -->, written by scripts/sync-site-footer.mjs. test/site-footer.test.js checks every copy is identical.
//
// The brand, support and the maker's name beside the link columns; under a rule, the social row, the Preferred Sources links and the
// maker's site. Styles: site-footer.css.

import { PREFERRED_MARK, PREFERRED_SOURCES } from "./preferred-sources.js";
import { SOCIAL_ACCOUNTS, SOCIAL_MARKS, socialLinksMarkup } from "./social-links.js";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "./support-email.js";

export const MAKER = Object.freeze({ name: "Vibhav Thoota", site: "vibhavthoota.dev", href: "https://vibhavthoota.dev", copyright: "© 2026 Vibhav Thoota" });

const column = (heading, links) => Object.freeze({ heading, links: Object.freeze(links.map((link) => Object.freeze(link))) });

export const FOOTER_COLUMNS = Object.freeze([
  column("Product", [
    { label: "Pricing", href: "/pricing" },
    { label: "Apps", href: "/apps" },
    { label: "Android", href: "/android" },
    { label: "Windows", href: "/vibhavgpt-windows" },
  ]),
  column("Resources", [
    { label: "The VibhavOS Guarantee", href: "/guarantee" },
    { label: "Sources", href: "/sources" },
    { label: "Source code", href: "https://github.com/Shourya-Thoota/vibhavos", external: true },
  ]),
  column("Legal", [
    { label: "Privacy Policy", href: "/privacy" },
    { label: "Terms of Service", href: "/terms" },
    // App stores expect the deletion page to be reachable from every page.
    { label: "Account deletion", href: "/account-deletion" },
  ]),
  column("Company", [
    { label: MAKER.name, href: MAKER.href, external: true },
    { label: "About VibhavOS", href: "https://vibhavgpt.org", external: true },
  ]),
]);

export const FOOTER_LINKS = Object.freeze(FOOTER_COLUMNS.flatMap((group) => group.links));

// The social accounts and their marks come from social-links.js, the one list (the Sources page reads it too), rendered by socialLinksMarkup.
export const FOOTER_SOCIAL = SOCIAL_ACCOUNTS;
export const FOOTER_ICONS = SOCIAL_MARKS;


const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const EXTERNAL = 'target="_blank" rel="noopener noreferrer"';
const newTab = (label) => `${label} (opens in a new tab)`;

// "Copy email" (2026-11-26), beside the support address. The footer is the same markup on the React pages and the static pages, so the
// button carries its own small handler (the site's policy allows inline script). It copies the address, says "Copied" for two seconds (the
// button is a polite live region, so a screen reader hears it), and if the clipboard is unavailable it says how to copy by hand instead.
const COPY_HANDLER = [
  "var b=this;",
  `var done=function(t){b.textContent=t;clearTimeout(b._t);b._t=setTimeout(function(){b.textContent='Copy email';},2000);};`,
  `if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText('${SUPPORT_EMAIL}').then(function(){done('Copied');},function(){done('Use the email link');});}`,
  "else{done('Use the email link');}",
].join("");

const anchor = (link, className = "") => `<a${className ? ` class="${className}"` : ""} href="${link.href}"${link.external ? ` ${EXTERNAL} aria-label="${escape(newTab(link.label))}"` : ""}>${escape(link.label)}</a>`;

// The trademark notice under the footer, word for word as the owner gave it. Google asks for the two Android sentences wherever its robot is used.
export const TRADEMARK_NOTICE = "Android is a trademark of Google LLC. The Android robot is reproduced or modified from work created and shared by Google and used according to terms described in the Creative Commons 3.0 Attribution License. Windows and Microsoft are trademarks of the Microsoft group of companies. All other trademarks belong to their respective owners.";

/** The footer's inner markup (no wrapper), identical everywhere it appears. */
export function siteFooterInner() {
  const columns = FOOTER_COLUMNS.map((group) => `<div class="site-footer__group"><p class="site-footer__heading">${escape(group.heading)}</p><ul>${group.links.map((link) => `<li>${anchor(link)}</li>`).join("")}</ul></div>`).join("");
  return [
    `<div class="site-footer__top">`,
    `<div class="site-footer__brand"><a class="site-footer__mark" href="/"><img src="/brand/vibhavgpt-icon-64.png" alt="" width="24" height="24" /><span>VibhavOS</span></a><span class="site-footer__contact"><a class="site-footer__support" href="${SUPPORT_MAILTO}">Email support</a><button type="button" class="site-footer__copy" aria-live="polite" onclick="${COPY_HANDLER}">Copy email</button></span>`,
    `<div class="site-footer__maker"><p class="site-footer__wordmark">${escape(MAKER.name)}</p><p class="site-footer__credit">${escape(MAKER.copyright)}</p></div>`,
    `</div>`,
    `<nav class="site-footer__links" aria-label="Site">${columns}</nav>`,
    `</div>`,
    `<div class="site-footer__bottom">`,
    `<nav class="site-footer__social" aria-label="VibhavOS on social media">${socialLinksMarkup()}</nav>`,
    `<p class="site-footer__preferred">${PREFERRED_SOURCES.map((source) => `<a href="${source.href}" ${EXTERNAL} aria-label="${escape(newTab(source.label))}">${PREFERRED_MARK}<span>${escape(source.label)}</span></a>`).join("")}</p>`,
    anchor({ label: MAKER.site, href: MAKER.href, external: true }, "site-footer__site"),
    `</div>`,
    `<p class="site-footer__legal">${escape(TRADEMARK_NOTICE)}</p>`,
  ].join("");
}

/** The whole footer element, as the static pages carry it. */
export function siteFooterHtml() {
  return `<footer class="site-footer">${siteFooterInner()}</footer>`;
}
