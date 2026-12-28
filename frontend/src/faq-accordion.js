// The one "Frequently asked questions" accordion (2026-11-26), for every FAQ on the site: the static pages (scripts/public-html.js writes this
// markup into them at build time) and the React pages (components/PublicPageDetails.jsx renders the same structure and classes).
//
// Each question is a real <button> inside the question's <h3>, with aria-expanded and aria-controls; each answer is a region labelled by its
// question. Every answer starts closed; a click (or Enter or Space, which a button already turns into a click) opens it, and another click
// closes it; several can be open at once. The answers are always in the page (search engines and screen readers get them from the HTML);
// closed, they take no height and are hidden from view and from the accessibility tree by CSS (public-pages.css), which also animates the
// height and opacity unless the reader asks for reduced motion.
//
// The static pages have no build step for their own script, so each button carries a short handler; the site's policy allows inline script.

const escapeHtml = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The ids that tie a question's button to its answer. */
export const faqIds = (index, prefix = "faq") => ({ question: `${prefix}-q${index}`, answer: `${prefix}-a${index}` });

/** The chevron on the right of each question; it turns down when the item opens. */
export const FAQ_CHEVRON = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6 4 4 4-4 4"/></svg>';

/** What a click does, for the static pages: flip this question's aria-expanded, and mark its item open or closed for the CSS. */
export const FAQ_TOGGLE_HANDLER = "var o=this.getAttribute('aria-expanded')!=='true';this.setAttribute('aria-expanded',String(o));var i=this.closest('.public-faq__item');if(i){if(o){i.setAttribute('data-open','')}else{i.removeAttribute('data-open')}}";

/**
 * The items, closed, as HTML. `renderAnswer` turns an answer into HTML that is already escaped (the default escapes it as plain text).
 */
export function faqItemsHtml(items, { prefix = "faq", renderAnswer = escapeHtml } = {}) {
  return items.map(([question, answer], index) => {
    const ids = faqIds(index, prefix);
    return `<div class="public-faq__item">`
      + `<h3><button type="button" class="public-faq__question" id="${ids.question}" aria-expanded="false" aria-controls="${ids.answer}" onclick="${FAQ_TOGGLE_HANDLER}">`
      + `<span>${escapeHtml(question)}</span><span class="public-faq__chevron" aria-hidden="true">${FAQ_CHEVRON}</span></button></h3>`
      + `<div class="public-faq__answer" id="${ids.answer}" role="region" aria-labelledby="${ids.question}"><div><p>${renderAnswer(answer)}</p></div></div>`
      + `</div>`;
  }).join("");
}
