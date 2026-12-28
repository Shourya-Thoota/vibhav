/**
 * "Frequently asked questions" as a click-to-open accordion (2026-11-26): one shared markup (frontend/src/faq-accordion.js) for the static pages
 * and the React pages, every answer closed at first and always in the HTML, and the FAQ structured data unchanged in form. The real-browser
 * behaviour (clicks, keyboard, animation) is in test/browser-faq-accordion.test.js.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { declarations, readCss } from "./support/css-rules.js";

const root = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const { FAQ_TOGGLE_HANDLER, faqIds, faqItemsHtml } = await import("../frontend/src/faq-accordion.js");
const { detailsHtml } = await import("../frontend/scripts/public-html.js");
const { PUBLIC_PAGES, pageStructuredData } = await import("../frontend/src/public-pages.js");

const items = (html) => [...html.matchAll(/<div class="public-faq__item">([\s\S]*?)<\/div><\/div><\/div>/g)].map((m) => m[1]);
const FAQ_PAGES = Object.keys(PUBLIC_PAGES).filter((page) => PUBLIC_PAGES[page].faq);

test("every FAQ the build writes is the accordion: real buttons, every answer closed, wired to a labelled region, and still in the HTML", () => {
  const staticPages = ["/sources", "/apps", "/android", "/vibhavgpt-windows", "/account-deletion"].filter((page) => PUBLIC_PAGES[page]?.faq);
  assert.ok(staticPages.length >= 5, staticPages.join(", "));
  for (const page of staticPages) {
    const html = detailsHtml(page).faq;
    const faq = PUBLIC_PAGES[page].faq;
    const found = items(html);
    assert.equal(found.length, faq.length, `${page}: one item per question`);
    faq.forEach(([question, answer], index) => {
      const ids = faqIds(index);
      const item = found[index];
      assert.match(item, new RegExp(`<h3><button type="button" class="public-faq__question" id="${ids.question}" aria-expanded="false" aria-controls="${ids.answer}"`), `${page} ${index}: a closed button in the heading`);
      assert.match(item, new RegExp(`<div class="public-faq__answer" id="${ids.answer}" role="region" aria-labelledby="${ids.question}">`), `${page} ${index}: a region labelled by its question`);
      assert.match(item, /class="public-faq__chevron" aria-hidden="true"><svg/, "a chevron");
      const text = (value) => value.replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
      assert.ok(text(item).includes(question), `${page}: the question is in the page`);
      assert.ok(text(item.replace(/<[^>]+>/g, "")).includes(answer.replace(/&/g, "&")), `${page}: the answer is in the HTML, not added on click`);
    });
    assert.doesNotMatch(html, /class="public-faq__item" data-open|aria-expanded="true"/, `${page}: nothing starts open`);
  }
});

test("the click handler opens a closed answer and closes an open one, on its own item only", () => {
  const item = { attrs: {}, setAttribute(name, value) { this.attrs[name] = value; }, removeAttribute(name) { delete this.attrs[name]; } };
  const button = { attrs: { "aria-expanded": "false" }, getAttribute(name) { return this.attrs[name]; }, setAttribute(name, value) { this.attrs[name] = value; }, closest: (selector) => (selector === ".public-faq__item" ? item : null) };
  const click = new Function(FAQ_TOGGLE_HANDLER);
  click.call(button);
  assert.equal(button.attrs["aria-expanded"], "true");
  assert.equal(item.attrs["data-open"], "");
  click.call(button);
  assert.equal(button.attrs["aria-expanded"], "false");
  assert.ok(!("data-open" in item.attrs));
  // A button is used, so Enter and Space reach this same handler as a click (no key handling of its own).
  assert.doesNotMatch(faqItemsHtml([["Q?", "A."]]), /onkeydown|onkeyup|tabindex/);
});

test("the FAQ structured data keeps its form: one Question per item, with the same words the page shows", () => {
  for (const page of FAQ_PAGES) {
    const graph = pageStructuredData(page)["@graph"];
    const faqNode = graph.find((node) => node["@type"] === "FAQPage");
    assert.ok(faqNode, `${page}: FAQPage`);
    assert.deepEqual(faqNode.mainEntity.map((q) => [q["@type"], q.name, q.acceptedAnswer["@type"], q.acceptedAnswer.text]), PUBLIC_PAGES[page].faq.map(([q, a]) => ["Question", q, "Answer", a]));
  }
});

test("copy: the Sources page's first answer names GitHub once, with every other word unchanged", () => {
  const [question, answer] = PUBLIC_PAGES["/sources"].faq[0];
  assert.equal(question, "Where do the links on this page go?");
  assert.equal((answer.match(/GitHub/g) ?? []).length, 1);
  assert.ok(answer.startsWith("To GitHub, for the public source code and the official releases, and to VibhavOS's profiles on YouTube, Instagram, X, Bluesky, Reddit, Threads and Facebook. Each link opens in a new tab"));
});

test("styles: closed answers take no room and are hidden; open ones show; the question is a 44px target with a visible focus ring; no motion when asked", () => {
  const css = readCss("frontend/src/public-pages.css");
  const closed = declarations(css, ".public-faq__answer");
  assert.equal(closed["grid-template-rows"], "0fr");
  assert.equal(closed.opacity, "0");
  assert.equal(closed.visibility, "hidden");
  assert.match(closed.transition, /grid-template-rows .*opacity .*visibility/);
  const opened = declarations(css, ".public-faq__item[data-open] > .public-faq__answer");
  assert.deepEqual([opened["grid-template-rows"], opened.opacity, opened.visibility], ["1fr", "1", "visible"]);
  assert.equal(declarations(css, ".public-faq__answer > div").overflow, "hidden");
  const question = declarations(css, ".public-faq__question");
  assert.equal(question["min-height"], "var(--hit-min)");
  assert.equal(question.width, "100%");
  assert.match(declarations(css, ".public-faq__question:focus-visible").outline, /var\(--ring-width\) solid var\(--color-focus\)/);
  assert.equal(declarations(css, ".public-faq__item[data-open] .public-faq__chevron").transform, "rotate(90deg)");
  assert.equal(declarations(css, ".public-faq__chevron, .public-faq__answer".split(", ")[0], { media: "(prefers-reduced-motion: reduce)" }).transition, "none");
  assert.equal(declarations(css, ".public-faq__answer", { media: "(prefers-reduced-motion: reduce)" }).transition, "none");
  // The dividers stay: a hairline between one item and the next, none above the first or below the last.
  assert.match(declarations(css, ".public-faq__item")["border-top"], /var\(--rule-fine\) solid var\(--color-rule\)/);
  assert.equal(declarations(css, ".public-faq__item:first-of-type")["border-top-color"], "transparent");
});

test("the React pages render the same accordion: one shared module, the same classes, ids and attributes", () => {
  const jsx = read("frontend/src/components/PublicPageDetails.jsx");
  assert.match(jsx, /import \{ FAQ_CHEVRON, faqIds \} from "\.\.\/faq-accordion\.js";/);
  for (const needle of ['className="public-faq__item"', 'className="public-faq__question"', "aria-expanded={expanded}", "aria-controls={ids.answer}", 'role="region"', "aria-labelledby={ids.question}", 'className="public-faq__answer"']) {
    assert.ok(jsx.includes(needle), needle);
  }
  assert.match(jsx, /useState\(\(\) => new Set\(\)\)/, "every answer starts closed, and several can be open");
  assert.match(read("frontend/scripts/public-html.js"), /\$\{faqItemsHtml\(page\.faq, \{ renderAnswer: \(answer\) => linkEmailsHtml\(escapeHtml\(answer\)\) \}\)\}/, "the static pages use the same module, with support addresses still links");
  assert.ok(jsx.includes("<div><p><EmailText text={answer} /></p></div>"), "the React answers keep support addresses as links");
  assert.match(detailsHtml("/account-deletion").faq, /<div class="public-faq__answer" id="faq-a0" role="region" aria-labelledby="faq-q0"><div><p>[^<]*<a href="mailto:support@vibhavgpt\.com">VibhavOS Support<\/a>/, "a closed answer's address is a mailto: link");
});
