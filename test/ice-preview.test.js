import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const exists = (rel) => existsSync(fileURLToPath(new URL(rel, import.meta.url)));
const load = (rel) => import(pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href);
const VENDOR = /\b(openai|anthropic|groq|openrouter|google|gemini|z\.ai|zhipu|glm|mistral|deepseek|qwen|llama|cohere|xai|grok|moonshot|kimi|claude|chatgpt|gpt-?\d)\b/i;

// The entrance at / (2026-12-26): a header, one screen with the ways to sign in beside a small product demo, then the plans, common
// questions and the site's footer. The words live in ice-preview/src/home-copy.ts, which the page and the build's readable HTML
// share; the routing is checked in test/home-routes.test.js and the browser in test/browser-homepage.test.js.
test("the homepage is the entrance: header, headline, privacy line, the ways in and a small demo", async () => {
  const page = read("../frontend/ice-preview/index.html");
  const app = read("../frontend/ice-preview/src/App.tsx");
  const copy = await load("../frontend/ice-preview/src/home-copy.ts");
  // The native app still frames the older static landing; it is not the web homepage.
  assert.match(read("../frontend/public/home/index.html"), /Think, study, and build with AI that respects your privacy\./);
  assert.match(page, /<title>VibhavOS: Private AI Chat, Image Creation and Study<\/title>/);
  assert.doesNotMatch(page, /noindex|nofollow/i);
  assert.match(page, /<div id="root"><!-- home-static --><\/div>/);
  // Words, from one module.
  assert.equal(copy.BRAND_NAME, "VibhavOS");
  assert.equal(copy.HEADLINE, "Chat, study and create.");
  assert.equal(copy.VALUE_PROP, "Private AI that never trains on your data.");
  assert.deepEqual(copy.SIGN_IN, { label: "Sign in", href: "/login" });
  assert.deepEqual(copy.CREATE_ACCOUNT, { label: "Create account", href: "/signup" });
  assert.deepEqual(copy.NAV_LINKS, [
    { label: "Pricing", href: "/pricing" },
    { label: "Apps", href: "/apps" },
    { label: "Guarantee", href: "/guarantee" },
  ]);
  assert.deepEqual(copy.LOG_IN, { label: "Log in", href: "/login" });
  assert.deepEqual(copy.TRY, { label: "Try VibhavOS", href: "/signup" });
  assert.doesNotMatch(JSON.stringify(copy), VENDOR);
  assert.doesNotMatch(JSON.stringify(copy), /—/, "no em dashes in text people read");
  // The page renders those words, with the real brand mark and accessible labels.
  assert.match(app, /from "\.\/home-copy"/);
  for (const name of ["BRAND_NAME", "HEADLINE", "VALUE_PROP", "SIGN_IN", "NAV_LINKS", "LOG_IN", "TRY"]) assert.ok(app.includes(name), `App reads ${name}`);
  assert.match(app, /<img className="home-start__mark" src="\/brand\/vibhavgpt-icon-512\.png"[^>]*alt=""/);
  assert.match(app, /<h1 className="home-start__headline">\{HEADLINE\}<\/h1>/);
  assert.match(app, /<ProductDemo \/>/);
  assert.match(app, /<nav className="home-start__nav" aria-label="Main">/);
  assert.match(app, /<HomeMore \/>\s*<\/main>\s*<HomeFooter \/>/, "the plans and questions, then the footer");
  // "Continue with Google" is a way to sign in, not the maker of a model: that one button's name and mark are set aside.
  assert.doesNotMatch(`${app}\n${page}`.replace(/\{ id: "google"[^\n]*|GoogleMark/g, ""), VENDOR);
});

test("the download button knows Windows, Android and a Mac; an iPhone, an iPad and anything else are left alone", async () => {
  const { appPlatform } = await load("../frontend/ice-preview/src/app-platform.ts");
  const safariMac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  assert.equal(appPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "windows");
  assert.equal(appPlatform("Mozilla/5.0 (Linux; Android 10; K)", 5), "android");
  assert.equal(appPlatform(safariMac, 0), "mac");
  // An iPad says it is a Mac; its touch screen gives it away.
  assert.equal(appPlatform(safariMac, 5), "other");
  assert.equal(appPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5), "other");
  assert.equal(appPlatform("Mozilla/5.0 (X11; Linux x86_64)"), "other");
  assert.equal(appPlatform("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)"), "other");
});

test("under the first screen: plans, four questions and the public footer, all from the product's own data; the old showcase stays gone", async () => {
  const page = read("../frontend/ice-preview/index.html");
  const app = read("../frontend/ice-preview/src/App.tsx");
  const main = read("../frontend/ice-preview/src/main.tsx");
  const sections = read("../frontend/ice-preview/src/HomeSections.tsx");
  for (const gone of ["frontend/ice-preview/src/components", "frontend/ice-preview/src/lib", "frontend/ice-preview/src/styles", "frontend/ice-preview/src/App.module.css", "frontend/ice-preview/src/showcase-script.ts", "frontend/ice-preview/fonts", "frontend/public/ice-preview"]) {
    assert.equal(exists(`../${gone}`), false, `${gone} is removed`);
  }
  for (const gone of ["Showcase", "Stories", "ModelsShowcase", "BuddyIntro", "WaveField", "SplashCursor", "orbits__", "hero-title", "osh-", 'id="models"', 'id="study"']) {
    assert.ok(!`${page}\n${app}\n${sections}`.includes(gone), `no ${gone} on the homepage`);
  }
  // One source each for prices, answers and the footer: nothing is written a second time here.
  assert.match(sections, /productKnowledgeFor\(creditsMode\)\.plans/);
  assert.match(sections, /pricingFaqFor\(creditsMode\)/);
  assert.match(sections, /siteFooterInner\(\)/);
  assert.doesNotMatch(sections, /\$\d+\.\d\d/, "no price is written here");
  assert.doesNotMatch(sections, VENDOR);
  const copy = await load("../frontend/ice-preview/src/home-copy.ts");
  const { PUBLIC_PAGES, pricingFaqFor } = await load("../frontend/src/public-pages.js");
  const answers = { "/pricing": pricingFaqFor(), "/guarantee": PUBLIC_PAGES["/guarantee"].faq };
  assert.equal(copy.FAQ_QUESTIONS.length, 4);
  for (const { page: from, question } of copy.FAQ_QUESTIONS) assert.ok(answers[from].some(([asked]) => asked === question), `${from} answers: ${question}`);
  // Nothing loads from another host: Inter is self-hosted, and nothing here is a tracker or a font CDN.
  assert.doesNotMatch(page, /fonts\.googleapis|fonts\.gstatic|google-analytics|googletagmanager/i);
  assert.doesNotMatch(`${app}\n${main}`, /google-analytics|googletagmanager/i);
  // The only off-site address in the entrance is the ecosystem link the copy module holds.
  const offSite = [...`${page}\n${app}`.matchAll(/https?:\/\/[a-z0-9.-]+/gi)].map((match) => match[0]);
  assert.deepEqual(offSite, [], "no off-site address in the page or its code (the footer's links come from site-footer.js)");
  const apiBase = read("../frontend/ice-preview/src/api-base.ts");
  assert.deepEqual([...`${main}\n${apiBase}`.matchAll(/https?:\/\/[a-z0-9.-]+/gi)].map((match) => match[0]), ["https://api."], "only the API origin template, built from this page's own host");
});

test("Daybreak is the default theme, Deep Space is styled, and the only web faces are self-hosted", () => {
  const page = read("../frontend/ice-preview/index.html");
  assert.match(page, /<html lang="en" data-theme="light">/);
  assert.match(page, /--home-bg: #ffffff;[\s\S]*?--home-ink: #18181b;/);
  assert.match(page, /:root\[data-theme="dark"\] \{[\s\S]*?--home-bg: #0b0f17;[\s\S]*?--home-ink: #f2f5fb;/);
  assert.match(page, /html \{ background-color: var\(--home-bg\);/);
  assert.match(page, /\.home-start \{\s*min-height: 100vh;\s*min-height: 100dvh;/, "the entrance fills at least one screen");
  // Inter Variable, from this origin, with both subsets and a preload of the Latin face.
  assert.match(page, /@font-face\{font-family:"Inter Variable";font-style:normal;font-weight:100 900;font-display:swap;src:url\(\/fonts\/v1\/inter\/inter-latin-wght-normal\.woff2\)/);
  assert.match(page, /@font-face\{font-family:"Inter Variable";[^}]*\/fonts\/v1\/inter\/inter-latin-ext-wght-normal\.woff2/);
  assert.match(page, /<link rel="preload" href="\/fonts\/v1\/inter\/inter-latin-wght-normal\.woff2" as="font" type="font\/woff2" crossorigin>/);
  assert.ok(exists("../frontend/public/fonts/v1/inter/inter-latin-wght-normal.woff2"));
  assert.ok(exists("../frontend/public/fonts/v1/inter/inter-latin-ext-wght-normal.woff2"));
  // The headlines' serif, Source Serif 4, also from this origin, with its licence beside it. Nothing else is named.
  assert.match(page, /@font-face\{font-family:"Source Serif 4";[^}]*src:url\(\/fonts\/v1\/source-serif-4\/source-serif-4-latin-opsz-normal\.woff2\)/);
  assert.match(page, /<link rel="preload" href="\/fonts\/v1\/source-serif-4\/source-serif-4-latin-opsz-normal\.woff2" as="font" type="font\/woff2" crossorigin>/);
  assert.ok(exists("../frontend/public/fonts/v1/source-serif-4/source-serif-4-latin-opsz-normal.woff2"));
  assert.match(read("../frontend/public/fonts/v1/source-serif-4/OFL.txt"), /SIL OPEN FONT LICENSE Version 1\.1/);
  const families = new Set([...page.matchAll(/font-family:\s*([^;}]+)/g)].map((match) => match[1].trim()));
  assert.deepEqual([...families].sort(), ['"Source Serif 4"', '"Source Serif 4", Georgia, serif', '"Inter Variable"', '"Inter Variable", system-ui, sans-serif'].sort());
  assert.doesNotMatch(page, /fonts\.googleapis|fonts\.gstatic/);
});

test("the product demo is scripted: every word is written down, and it calls no model or API", () => {
  const demo = ["ProductDemo.tsx", "product-demo-script.ts", "ProductDemoPicture.tsx"].map((file) => read(`../frontend/src/components/${file}`)).join("\n");
  assert.doesNotMatch(demo, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|apiBase|\/api\//, "nothing is sent or loaded");
  assert.doesNotMatch(demo, /https?:\/\/(?!www\.w3\.org)/, "no off-site address");
  assert.match(demo, /Scripted demo/);
  assert.match(demo, /Nothing here calls a model/);
  // Only the house names a reader can pick in the app, never a provider or its model.
  assert.doesNotMatch(read("../frontend/src/components/product-demo-script.ts"), VENDOR);
});

test("signed-in visitors never see the entrance: the page checks the session first and goes straight to chat", () => {
  const main = read("../frontend/ice-preview/src/main.tsx");
  const page = read("../frontend/ice-preview/index.html");
  const render = main.indexOf("createRoot(root).render");
  const redirect = main.indexOf('location.replace("/app/chat")');
  assert.ok(redirect > 0 && render > redirect, "the entrance mounts only when no member is signed in");
  assert.match(main, /fetch\(`\$\{apiBase\(\)\}\/api\/auth\/get-session`/, "asks the session endpoint first");
  assert.match(main, /credentials: "include"/);
  assert.match(main, /data\?\.user/);
  assert.match(main, /AbortController/, "a slow or unreachable API never holds a visitor on a blank page");
  assert.doesNotMatch(main, /"\/api\/me"/, "a signed-out visitor is not sent through a 401");
  // The readable page is hidden as soon as script runs, so a signed-in visitor never sees it flash; without script it still shows.
  assert.match(page, /\.home-js \.home-static \{ display: none; \}/);
  assert.match(page, /document\.documentElement\.classList\.add\("home-js"\)/);
});
