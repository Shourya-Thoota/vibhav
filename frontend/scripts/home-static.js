// The homepage as plain, readable HTML: what a search engine and a reader without script get at / (2026-12-24). The build writes it
// into the entrance page's #root (prerender-public.js); the interactive page replaces it when it starts. Every word comes from
// ice-preview/src/home-copy.ts, the same module the page reads, so the two cannot say different things. No claim is written here.
import { escapeHtml } from "./public-html.js";

/**
 * @param {object} copy  ice-preview/src/home-copy.ts
 * @param {{ more: string, footer: string }} sections  the plans with the questions, and the site's footer, rendered from
 *   ice-preview/src/HomeSections.tsx
 */
export function homeStaticHtml(copy, { more, footer }) {
  const { BRAND_NAME, HEADLINE, VALUE_PROP, SIGN_IN, CREATE_ACCOUNT, PRIVACY_NOTE, PRIVACY_LINK, APPS, NAV_LINKS, LOG_IN, TRY } = copy;
  if (!BRAND_NAME || !HEADLINE || !VALUE_PROP || !SIGN_IN?.href || !CREATE_ACCOUNT?.href || !PRIVACY_NOTE || !PRIVACY_LINK?.href || !APPS?.href || !NAV_LINKS?.length || !LOG_IN?.href || !TRY?.href || !more || !footer) {
    throw new Error("The homepage's readable HTML is missing its copy.");
  }
  const link = ({ label, href }, extra = "") => `<a${extra} href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
  const pages = NAV_LINKS.map((item) => `          ${link(item, ' class="home-start__page"')}`).join("\n");
  return `<div class="home-start home-static">
      <header class="home-start__top">
        <span class="home-start__brand">
          <img class="home-start__mark" src="/brand/vibhavgpt-icon-512.png" width="32" height="32" alt="" decoding="async">
          <span class="home-start__name">${escapeHtml(BRAND_NAME)}</span>
        </span>
        <nav class="home-start__nav" aria-label="Main">
${pages}
          ${link(LOG_IN, ' class="home-start__login"')}
          ${link(TRY, ' class="home-start__try"')}
        </nav>
      </header>
      <main>
        <div class="home-start__body">
          <div class="home-start__center">
            <h1 class="home-start__headline">${escapeHtml(HEADLINE)}</h1>
            <p class="home-start__line">${escapeHtml(VALUE_PROP)}</p>
            <div class="home-start__card">
              <nav class="home-start__actions" aria-label="Get started">
                ${link(SIGN_IN, ' class="home-start__btn home-start__btn--primary"')}
                ${link(CREATE_ACCOUNT, ' class="home-start__btn"')}
              </nav>
              <p class="home-start__note">${escapeHtml(PRIVACY_NOTE)} ${link(PRIVACY_LINK)}</p>
            </div>
            ${link(APPS, ' class="home-start__apps"')}
          </div>
        </div>
        ${more}
      </main>
      ${footer}
    </div>`;
}
