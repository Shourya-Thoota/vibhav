import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The public homepage (frontend/public/home/index.html) and the public Pricing
// page: what they promise, where their actions lead, and that the copy is plain.
// Rendering is covered in browser-redesign.test.js.
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const home = read("frontend/public/home/index.html");
const body = home.slice(home.indexOf("<body"));
const script = home.slice(home.lastIndexOf("<script>"));
const text = body.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&rarr;|&middot;|&hellip;|&uarr;|&nbsp;|&#10003;/g, " ").replace(/\s+/g, " ");
const css = home.match(/<style>([\s\S]*?)<\/style>/)[1];
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");

test("the homepage says what the product does, plainly, with truthful approved claims", () => {
  assert.match(home, /<h1 id="hero-title">Think, study, and build with AI that respects your privacy\.<\/h1>/);
  // The hero's promise is the Guarantee's, as the Privacy Policy and the Guarantee page publish it.
  assert.match(text, /No ads\. We never sell your data or train on your chats\./);
  const legal = read("frontend/src/Legal.jsx");
  assert.ok(legal.includes("We never train on your chats, never sell your data and never show ads."), "the published policy says the same");
  // The copy is literal: what each part does, in the words a person would use.
  for (const line of ["Turn your notes into practice, make something you can use, or get help with an everyday question.", "Turn your notes into your next study session.", "Flashcards you can flip, shuffle and mark as known", "Describe a small app, then run it and download it.", "Not every request works on the first try", "Build is included in the Pro and Max plans.", "Start with the free plan."]) assert.ok(text.includes(line), line);
  for (const gone of ["AI chat, study tools and image creation.", "Explore features", "Features", "You can start on the free plan.", "A quick tour", "Scroll to watch"]) assert.ok(!text.includes(gone), `removed: ${gone}`);
  // The plans live on the Pricing page: the homepage has no prices or plan table.
  assert.doesNotMatch(text, /per month|\$\d|Compare plans|Not available to purchase/, "no plan prices on the homepage");
  const app = read("frontend/src/App.jsx");
  assert.ok(app.includes("We never train on your chats. We never sell your data. We never show ads. Export everything or delete your account whenever you like."), "the four promises are on the Pricing page");
  assert.doesNotMatch(text, /actual AI|AI cost|launch date|coming soon/i, "no allowance dollars, launch dates or promises");
  // No invented proof, template slogans, competitor claims or vendor names.
  assert.doesNotMatch(text, /testimonial|trusted by|\d[\d,.]*\s?(k|m)?\+? users|unlock|supercharge|revolutioni|limitless|ultimate|future of|seamless|effortless|think out loud|your space to|built for the way|meet your|everything you need|think bigger|all[- ]in[- ]one|powerful|game[- ]chang|cutting[- ]edge|next[- ]level|chatgpt|claude|cloudflare/i);
  for (const vendor of ["openai", "openrouter", "groq", "anthropic", "gemini", "deepseek", "qwen", "kimi", "grok", "mermaid"]) assert.doesNotMatch(text.toLowerCase(), new RegExp(`\\b${vendor}\\b`), vendor);
  assert.doesNotMatch(text, /—|–/, "no em or en dashes in page copy");
});

test("every call to action leads to an existing destination", () => {
  const hrefs = [...body.matchAll(/href="([^"]+)"/g)].map((match) => match[1]).filter((href) => !href.startsWith("data:"));
  // The shared footer's profile links and support address (site-footer.js; test/social-links.test.js checks them).
  const social = new Set(["https://www.reddit.com/user/VibhavGPT/", "https://x.com/vibhavgpt", "https://www.instagram.com/vibhavgpt.ai", "https://www.threads.com/@vibhavgpt.ai", "https://bsky.app/profile/vibhavgpt.bsky.social", "https://facebook.com/vibhavgpt", "https://youtube.com/@vibhavthoota", "https://github.com/Shourya-Thoota/vibhavos", "mailto:support@vibhavgpt.com"]);
  // "Add to Preferred Sources" (preferred-sources.js): Google's page with each of our two domains typed in.
  for (const domain of ["vibhavgpt.com", "vibhavthoota.dev"]) social.add(`https://www.google.com/preferences/source?q=${domain}`);
  for (const href of hrefs) assert.ok(social.has(href) || /^(\/|\/(signup|app|app\/study|pricing|apps|guarantee|privacy|terms|account-deletion|android|vibhavgpt-windows|sources)|#(main|models|study|build)|https:\/\/github\.com\/Shourya-Thoota\/vibhavgpt|https:\/\/vibhavthoota\.dev|https:\/\/vibhavgpt\.org)$/.test(href), `unexpected link ${href}`);
  for (const id of ["main", "models", "study", "build"]) assert.match(body, new RegExp(`id="${id}"`), `anchor #${id} exists`);
  for (const id of ["plans", "features", "privacy", "showcase"]) assert.doesNotMatch(body, new RegExp(`id="${id}"|href="#${id}"`), `no leftover #${id}`);
  assert.match(body, /<a href="\/pricing">Pricing<\/a>/, "the nav's Pricing opens the Pricing page");
  assert.match(body, /<a class="header-cta" href="\/app" id="nav-signin">Sign in<\/a>/, "Sign in opens the app, which asks a visitor to sign in");
  assert.match(body, /<a class="hero__cta" href="\/signup" id="hero-start">Get started free<\/a>/);
  assert.match(body, /<a href="\/privacy">Privacy Policy<\/a>/, "the privacy claim links to the policy");
  // No fake search, sales links or empty menus copied from a reference site.
  assert.doesNotMatch(body, /type="search"|Contact sales|Talk to sales|Under attack|aria-haspopup/i);
  assert.doesNotMatch(home, /tour|SCENES|skip-tour/i, "the scroll tour is gone");
});

test("planetary identity is one horizon: no starfield, orbs or planet images", () => {
  assert.doesNotMatch(home, /class="stars"|planets\/(earth|venus|mars)\.webp|planets\/guarantee\.svg/);
  assert.doesNotMatch(home, /class="horizon"/);
});

test("the hero is one ember panel drawn in CSS: no image, video, canvas or script behind it", () => {
  const hero = body.match(/<section class="hero"[\s\S]*?<\/section>/)[0];
  assert.doesNotMatch(hero, /<(img|video|canvas|svg|picture|iframe)\b/, "nothing but the words and the button");
  assert.match(cssNoComments, /\.hero__panel\{[^}]*border-radius:16px/);
  assert.match(cssNoComments, /\.hero\{padding:16px 16px 0\}/, "inset 16px from the page edges");
  assert.match(cssNoComments, /\.hero__panel::before\{[^}]*radial-gradient\(circle,var\(--ember-dot\) 0 1px,transparent 1\.5px\);background-size:12px 12px/, "the dot field");
  assert.doesNotMatch(cssNoComments, /@keyframes|animation:(?!none)/, "nothing on the page animates by itself");
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, "no glass on this page");
});

test("navigation keeps the signed-in swap, a keyboard-safe mobile menu and the creator credit", () => {
  // The brand goes to the homepage at / (2026-11-22; /home redirects there).
  assert.match(home, /<a class="brand" href="\/"><img src="\/brand\/vibhavgpt-icon-64\.png"/);
  assert.match(home, /fetch\(`\$\{apiBase\}\/api\/me`, \{ credentials: "include", cache: "no-store" \}\)/);
  assert.match(script, /if \(signin\) \{ signin\.textContent = "Open app"; signin\.href = "\/app"; \}/);
  assert.match(script, /for \(const id of \["hero-start", "closing-start", "menu-start"\]\)[\s\S]*?link\.textContent = "Open VibhavOS"; link\.href = "\/app";/);
  assert.match(home, /<button class="menu-toggle" type="button" aria-expanded="false" aria-controls="site-menu" aria-label="Open menu">/);
  assert.match(script, /event\.key === "Escape" && !menu\.hidden\) setOpen\(false\)/, "Escape closes the menu and returns focus");
  assert.match(home, /<a class="skip" href="#main">Skip to content<\/a>/);
  // The page's footer as served (this static page is its own rendered output), read by element rather than in one fixed order.
  const footer = /<footer class="site-footer">[\s\S]*?<\/footer>/.exec(home)?.[0] ?? "";
  const source = /<a ([^>]*)>Source code<\/a>/.exec(footer)?.[1] ?? "";
  for (const attribute of ['href="https://github.com/Shourya-Thoota/vibhavos"', 'target="_blank"', 'rel="noopener noreferrer"', 'aria-label="Source code (opens in a new tab)"']) {
    assert.ok(source.includes(attribute), `the footer's Source code link has ${attribute}`);
  }
  assert.match(footer, />© 2026 Vibhav Thoota</, "the creator credit is in the footer");
  assert.match(home, /<script src="\/theme\/appearance-boot\.js"><\/script>/, "the saved appearance applies before first paint");
});

test("the public Pricing page has no sky decoration and keeps the plans unchanged", () => {
  const app = read("frontend/src/App.jsx");
  const pricing = app.slice(app.indexOf("export function PublicPricing"), app.indexOf("function Billing("));
  assert.match(pricing, /<div className="pricing-page">/);
  assert.match(pricing, /<Billing tier="visitor" publicPreview \/>/, "the plans themselves are unchanged");
  assert.doesNotMatch(pricing, /planets\/|cosmos|stars|orbit/);
  const sheet = read("frontend/src/pricing.css");
  assert.doesNotMatch(sheet, /pricing-cosmos/);
  assert.doesNotMatch(sheet.slice(sheet.indexOf("The public /pricing page (PublicPricing)")), /#[0-9a-f]{3,8}\b/i, "theme tokens only");
});
