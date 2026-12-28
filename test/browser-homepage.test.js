// The logged-out entrance at / (2026-12-26) in a real browser against the built site: a header, then one screen with the ways in beside the
// scripted product demo (stacked on a phone), then the plans, common questions and the site's footer, in Daybreak (the default) and Deep
// Space; no sideways scroll, no console, CSP, failed-request or cross-host errors, sharp contrast, accessible names, a readable page without
// script, links that go where they say, and signed-in visitors sent straight into chat without the entrance ever painting.
// Needs `npm run build` in frontend/ first. The site's CSP from Caddyfile is added to every page response (without upgrade-insecure-requests,
// which an http test server cannot follow), so a violation would show up in the run. The fixture server's sample session is used for the
// signed-in checks, never a real account.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";
import { auditContrast } from "../scripts/contrast-audit.mjs";
import { FOOTER_LINKS as SITE_LINKS } from "../frontend/src/site-footer.js";

const dist = path.resolve("frontend/dist");
const skip = fs.existsSync(path.join(dist, "ice-preview/index.html")) && fs.existsSync(path.join(dist, "index.html")) ? false : "frontend/dist is not built";
const SIZES = [[320, 568], [390, 844], [768, 1024], [1280, 720], [1440, 900], [1475, 736]];
const THEMES = ["light", "dark"];
const BG = { light: "rgb(255, 255, 255)", dark: "rgb(11, 15, 23)" };
const PRIMARY_BG = { light: "rgb(24, 24, 27)", dark: "rgb(242, 245, 251)" };
const LEAD = ["Chat, study and create.", "Private AI that never trains on your data."];
const PREFERRED = ["vibhavgpt.com", "vibhavthoota.dev"].map((domain) => ({ text: `Add ${domain} to Preferred Sources`, href: `https://www.google.com/preferences/source?q=${domain}` }));
const NOTE = "We never train on your chats or sell your data. Privacy Policy";
// Beside the demo. With script: the sign-in card. Without it: two plain links.
const WORDS = [...LEAD, "Continue with Google", "Continue with Microsoft Soon Discord Soon", "OR", "Continue with email", NOTE, "Get the apps"];
const STATIC_WORDS = [...LEAD, "Sign in", "Create account", NOTE, "Get the apps"];
// The test server reports Google alone, so Microsoft and Discord are announced as coming.
const BUTTONS = ["Continue with Google", "Continue with MicrosoftSoon", "DiscordSoon", "Continue with email"].map((text) => ({ text, href: null }));
// The download button follows the visitor's system, so every run says which system it is.
const UA = {
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36",
  android: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
};
const STATIC_BUTTONS = [{ text: "Sign in", href: "/login" }, { text: "Create account", href: "/signup" }];
const PAGE_LINKS = [{ text: "Pricing", href: "/pricing" }, { text: "Apps", href: "/apps" }, { text: "Guarantee", href: "/guarantee" }];
const LOG_IN = { text: "Log in", href: "/login" };
const TRY = { text: "Try VibhavOS", href: "/signup" };
// A phone keeps the way in: the page links go first (they are all in the footer), then "Log in".
const headerLinks = (width) => (width > 760 ? [...PAGE_LINKS, LOG_IN, TRY] : width > 420 ? [LOG_IN, TRY] : [TRY]);
const FOOTER_LINKS = SITE_LINKS.map((link) => ({ text: link.label, href: link.href }));
const PLANS = [
  { name: "Free", price: "$0", cta: "Start free", href: "/signup" },
  { name: "Plus", price: "$4.99", cta: "Get Plus", href: "/app?billing" },
  { name: "Pro", price: "$12.99", cta: "Get Pro", href: "/app?billing" },
  { name: "Max", price: "$49.99", cta: "Get Max", href: "/app?billing" },
];
const QUESTIONS = ["Can I change or cancel my plan?", "How do allowances reset?", "Does no training mean my messages are never processed?", "How can I keep a copy or leave the service?"];
const VENDOR = /\b(openai|anthropic|groq|openrouter|google|gemini|z\.ai|glm|gpt|chatgpt|claude|mistral|deepseek|qwen|llama|cohere|grok|nova|nebula|vesper)\b/i;
const caddy = fs.readFileSync("frontend/Caddyfile", "utf8");
const CSP = caddy.match(/Content-Security-Policy "([^"]+)"/)[1].replace(/;\s*upgrade-insecure-requests/i, "").replace(/\s*upgrade-insecure-requests;?/i, "");

let browser; const servers = {};
test.before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath: systemBrowser() });
  for (const signedIn of [false, true]) {
    const server = serve({ signedIn });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers[signedIn ? "in" : "out"] = { server, base: `http://127.0.0.1:${server.address().port}` };
  }
});
test.after(async () => { await browser?.close(); for (const { server } of Object.values(servers)) server.close(); });

async function open(pathname, { width = 1440, height = 900, storedTheme = null, signedIn = false, javaScriptEnabled = true, reducedMotion = "no-preference", colorScheme = "light", userAgent = UA.linux, providers = null, initScript = null } = {}) {
  const base = servers[signedIn ? "in" : "out"].base;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion, javaScriptEnabled, userAgent });
  if (initScript) await context.addInitScript(initScript);
  // A chosen theme is what a reader set in the app: vibhavgpt-theme plus vibhavgpt-theme-chosen. No stored settings means the default.
  if (storedTheme) await context.addInitScript((theme) => { try { localStorage.setItem("vibhavgpt-theme-chosen", "1"); localStorage.setItem("vibhavgpt-theme", theme); } catch {} }, storedTheme);
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (event) => window.__csp.push(`${event.violatedDirective} ${event.blockedURI}`));
    // Watches every frame: a signed-in visitor must never see an entrance paint, not even for one frame.
    try { sessionStorage.removeItem("entrance-painted"); } catch {}
    const watch = () => {
      const entrance = document.querySelector(".home-start");
      if (entrance && entrance.getClientRects().length > 0) { try { sessionStorage.setItem("entrance-painted", "1"); } catch {} }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
  const page = await context.newPage();
  const problems = [];
  const requests = [];
  const httpErrors = [];
  const responses = new Map();
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error") problems.push(`console: ${message.text()}`); });
  page.on("requestfailed", (request) => problems.push(`request failed: ${request.url()} (${request.failure()?.errorText})`));
  page.on("request", (request) => { if (request.url().startsWith("http")) requests.push(request.url()); });
  page.on("response", (response) => {
    const pathname = new URL(response.url()).pathname;
    responses.set(pathname, response.status());
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${pathname}`);
  });
  // Production's CSP, on every page response (not API responses: the API is its own service).
  await page.route((url) => url.origin === base && !url.pathname.startsWith("/api/"), async (route) => {
    // maxRedirects 0: the browser itself must see a 301 so the address bar changes to where the route moved.
    const response = await route.fetch({ maxRedirects: 0 });
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": CSP } });
  });
  // The sample session: 200 with null for a visitor (as the session endpoint does, so no 401 reaches the console), 200 with the user
  // for the sample account (the fixture's own /api/me answers the same account).
  await page.route(`${base}/api/auth/get-session`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: signedIn ? JSON.stringify({ user: { id: "usr_design_sample", name: "Avery Sample", email: "avery@example.com" }, session: { id: "ses_design_sample" } }) : "null",
  }));
  if (providers) await page.route(`${base}/api/sign-in-options`, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ socialProviders: providers }) }));
  const response = await page.goto(base + pathname, { waitUntil: "load" });
  return { context, page, base, response, problems, requests, httpErrors, responses };
}

// Unroute before closing: a request still in flight (an image the app asks for just as a test ends) must not reject a route callback.
async function close(run) {
  await run.page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
  await run.context.close();
}

const demoOf = (page) => page.getByRole("region", { name: "Product demo" });

async function ready(page) {
  await page.locator(".home-start__center").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForFunction(() => { const img = document.querySelector(".home-start__mark"); return Boolean(img && img.complete && img.naturalWidth > 0); }, null, { timeout: 15000 });
  // The sign-in card asks which providers are set up, and the demo (its own chunk) arrives.
  await page.locator(".home-start__provider").first().waitFor({ timeout: 15000 });
  await demoOf(page).getByRole("tabpanel").waitFor({ timeout: 15000 });
  await page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0), null, { timeout: 15000 });
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.waitForTimeout(150);
}

function measure(page) {
  return page.evaluate(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }; };
    const line = document.querySelector(".home-start__line");
    const range = document.createRange(); range.selectNodeContents(line);
    const img = document.querySelector(".home-start__mark");
    const buttons = [...document.querySelectorAll(".home-start__btn")];
    const footerLinks = [...document.querySelectorAll(".site-footer__links a")];
    const credit = document.querySelector(".site-footer__credit");
    const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    return {
      lang: document.documentElement.lang,
      title: document.title,
      theme: document.documentElement.getAttribute("data-theme"),
      hasScriptClass: document.documentElement.classList.contains("home-js"),
      bg: getComputedStyle(document.documentElement).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      innerWidth, innerHeight, scrollY,
      scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight,
      bodyScrollWidth: document.body.scrollWidth, bodyScrollHeight: document.body.scrollHeight,
      entrance: box(document.querySelector(".home-start")),
      header: box(document.querySelector(".home-start__top")),
      brand: document.querySelector(".home-start__name").textContent,
      nav: [...document.querySelectorAll(".home-start__nav a")].filter(shown).map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href"), ...box(a) })),
      hero: box(document.querySelector(".home-start__body")),
      center: box(document.querySelector(".home-start__center")),
      plansBox: box(document.querySelector(".home-plans")),
      plans: [...document.querySelectorAll(".home-plan")].map((card) => ({ name: card.querySelector(".home-plan__name").textContent, price: card.querySelector(".home-plan__price b").textContent, cta: card.querySelector(".home-plan__cta").textContent, href: card.querySelector(".home-plan__cta").getAttribute("href"), ...box(card) })),
      periodShown: shown(document.querySelector(".home-plans__period")),
      faq: box(document.querySelector(".home-faq")),
      questions: [...document.querySelectorAll(".home-faq h3")].map((h) => h.textContent.trim()),
      answersShown: [...document.querySelectorAll(".home-faq__answer")].filter(shown).length,
      footer: box(document.querySelector(".site-footer")),
      mark: { ...box(img), alt: img.getAttribute("alt"), loaded: img.complete && img.naturalWidth > 0, naturalWidth: img.naturalWidth, src: img.getAttribute("src") },
      line: { ...box(line), text: line.textContent, lines: [...range.getClientRects()].filter((r) => r.width > 0).length },
      h1: { text: document.querySelector("h1")?.textContent, count: document.querySelectorAll("h1").length, font: getComputedStyle(document.querySelector("h1")).fontFamily },
      demo: document.querySelector(".home-start__demo") ? box(document.querySelector(".home-start__demo")) : null,
      buttons: buttons.map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href"), isPrimary: a.classList.contains("home-start__btn--primary"), bg: getComputedStyle(a).backgroundColor, ...box(a) })),
      footerLinks: footerLinks.map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href"), ...box(a) })),
      credit: { text: credit.textContent.trim(), ...box(credit) },
      preferred: [...document.querySelectorAll(".site-footer__preferred a")].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href"), target: a.getAttribute("target"), rel: a.getAttribute("rel"), ...box(a) })),
      navLabels: [...document.querySelectorAll(".home-start nav")].map((n) => n.getAttribute("aria-label")),
      images: [...document.images].map((i) => ({ hasAlt: i.hasAttribute("alt"), alt: i.getAttribute("alt"), loaded: i.complete && i.naturalWidth > 0 })),
      unnamedLinks: [...document.querySelectorAll("a")].filter((a) => !(a.textContent.trim() || a.getAttribute("aria-label"))).length,
      // The words beside the demo; the demo's captions change as it plays and are checked with the demo.
      text: document.querySelector(".home-start__center").innerText.replace(/\s+/g, " ").trim(),
      fonts: [...document.fonts].map((f) => ({ family: f.family, weight: f.weight, status: f.status })),
    };
  });
}

const contrastFailures = (page) => page.evaluate(`(${auditContrast.toString()})()`);

test("no sideways scroll, zero errors and sharp contrast at every size in Daybreak and Deep Space; the ways in and the demo fill one desktop screen", { skip }, async () => {
  for (const [width, height] of SIZES) {
    for (const theme of THEMES) {
      // Daybreak is the default with nothing stored, even when the system prefers dark; Deep Space needs the reader's saved choice.
      const run = await open("/", { width, height, reducedMotion: "reduce", storedTheme: theme === "dark" ? "dark" : null, colorScheme: theme === "dark" ? "light" : "dark" });
      const where = `${width}x${height} ${theme}`;
      const desktop = width >= 961;
      try {
        await ready(run.page);
        const m = await measure(run.page);
        const csp = await run.page.evaluate(() => window.__csp);
        assert.deepEqual(run.problems, [], `${where}: no console errors, page errors or failed requests`);
        assert.deepEqual(run.httpErrors, [], `${where}: no error responses`);
        assert.deepEqual(csp, [], `${where}: no CSP violations`);
        assert.ok(run.requests.length > 0 && run.requests.every((url) => url.startsWith(run.base + "/")), `${where}: every request is same-origin (${run.requests.filter((url) => !url.startsWith(run.base + "/"))})`);
        assert.equal(run.responses.get("/"), 200);
        assert.equal(run.responses.get("/api/auth/get-session"), 200, `${where}: the session check answers 200 for a visitor (no 401 in the console)`);
        assert.ok(run.requests.some((url) => url.endsWith("/fonts/v1/inter/inter-latin-wght-normal.woff2")), `${where}: Inter comes from this origin`);

        assert.equal(m.theme, theme, `${where}: theme`);
        assert.equal(m.lang, "en");
        assert.equal(m.bg, BG[theme], `${where}: page background`);
        assert.equal(m.bodyBg, BG[theme], `${where}: body background`);
        assert.equal(m.scrollWidth, m.innerWidth, `${where}: no sideways scroll`);
        assert.equal(m.bodyScrollWidth, m.innerWidth, `${where}: no sideways scroll on the body`);
        assert.equal(m.scrollY, 0);
        if (desktop) {
          assert.ok(m.hero.bottom <= m.innerHeight + 1, `${where}: the first screen holds the whole hero (${m.hero.bottom} > ${m.innerHeight})`);
          assert.ok(m.center.right <= m.demo.left, `${where}: the ways in are beside the demo`);
          assert.ok(m.demo.top >= m.header.bottom - 1 && m.demo.bottom <= m.innerHeight && m.demo.right <= m.innerWidth, `${where}: the whole demo is on screen, under the header`);
          assert.ok(m.demo.width <= m.innerWidth * 0.48, `${where}: the demo takes under half the width (${m.demo.width})`);
        } else {
          assert.ok(m.demo.top >= m.center.bottom - 1 && m.plansBox.top >= m.demo.bottom - 1, `${where}: the demo sits between the ways in and the plans`);
          assert.ok(m.demo.left >= 0 && m.demo.right <= m.innerWidth, `${where}: the demo fits the width`);
          assert.ok(Math.abs((m.center.left + m.center.right) / 2 - m.innerWidth / 2) <= 1, `${where}: centred horizontally`);
        }
        assert.ok(m.plansBox.top >= m.hero.bottom - 1 && m.faq.top >= m.plansBox.bottom - 1 && m.footer.top >= m.faq.bottom - 1, `${where}: hero, plans, questions, footer, in that order`);

        assert.equal(m.brand, "VibhavOS");
        assert.deepEqual(m.nav.map(({ text, href }) => ({ text, href })), headerLinks(width), `${where}: the header's links`);
        for (const link of m.nav) assert.ok(link.height >= 44 && link.left >= 0 && link.right <= m.innerWidth, `${where}: ${link.text} is a comfortable target on screen (${link.width}x${link.height})`);
        assert.deepEqual(m.plans.map(({ name, price, cta, href }) => ({ name, price, cta, href })), PLANS, `${where}: the four plans`);
        for (const card of m.plans) assert.ok(card.left >= 0 && card.right <= m.innerWidth, `${where}: the ${card.name} card fits`);
        assert.deepEqual(m.questions, QUESTIONS, `${where}: the questions`);
        assert.equal(m.answersShown, 0, `${where}: answers start closed`);
        assert.equal(m.text, WORDS.join(" "), `${where}: the entrance's words`);
        // "Continue with Google" is a way to sign in, not the maker of a model. The same goes for Google's Preferred Sources links.
        const words = await run.page.evaluate(() => document.querySelector("main").innerText);
        const own = words.split(await demoOf(run.page).innerText()).join(" ").replace("Continue with Google", "");
        assert.doesNotMatch(own, VENDOR, `${where}: no provider or retired model name`);
        assert.equal(m.h1.count, 1);
        assert.equal(m.h1.text, "Chat, study and create.");
        assert.match(m.h1.font, /^"Source Serif 4"/, `${where}: the headline is set in Source Serif 4`);
        for (const family of ["Inter Variable", "Source Serif 4"]) assert.ok(m.fonts.some((f) => f.family.includes(family) && f.status === "loaded"), `${where}: ${family} is loaded`);
        // Both are served from this origin (every request is, above).
        for (const face of m.fonts) assert.match(face.family, /^"?(Inter Variable|Source Serif 4)"?$/, `${where}: no other font`);

        assert.deepEqual(m.mark.alt, "", `${where}: the brand mark is decorative (the name is right beside it)`);
        assert.equal(m.mark.src, "/brand/vibhavgpt-icon-512.png");
        assert.ok(m.mark.loaded && m.mark.naturalWidth > 0, `${where}: the brand mark loads`);
        assert.ok(m.mark.left >= 0 && m.mark.right <= m.innerWidth, `${where}: the brand mark is on screen`);
        assert.equal(m.line.text, "Private AI that never trains on your data.");
        assert.ok(m.line.left >= 0 && m.line.right <= m.innerWidth, `${where}: the value prop fits the width`);
        assert.deepEqual(m.buttons.map(({ text, href }) => ({ text, href })), BUTTONS, `${where}: the ways in`);
        assert.deepEqual(m.buttons.map((b) => b.isPrimary), [false, false, false, true], `${where}: the email button is the primary action`);
        assert.equal(m.buttons.at(-1).bg, PRIMARY_BG[theme], `${where}: primary action colour`);
        for (const button of m.buttons) {
          assert.ok(button.height >= 44 && button.width >= 44, `${where}: ${button.text} is a comfortable target (${button.width}x${button.height})`);
          assert.ok(button.left >= 0 && button.right <= m.innerWidth, `${where}: ${button.text} is on screen`);
          if (height >= 800) assert.ok(button.bottom <= m.innerHeight, `${where}: ${button.text} is above the fold`);
        }
        assert.deepEqual(m.footerLinks.map(({ text, href }) => ({ text, href })), FOOTER_LINKS, `${where}: footer links`);
        for (const link of m.footerLinks) {
          assert.ok(link.height >= 44, `${where}: ${link.text} is a comfortable target`);
          assert.ok(link.left >= 0 && link.right <= m.innerWidth, `${where}: ${link.text} fits the width`);
        }
        assert.equal(m.credit.text, "© 2026 Vibhav Thoota");
        assert.deepEqual(m.preferred.map(({ text, href }) => ({ text, href })), PREFERRED, `${where}: the Preferred Sources links`);
        for (const link of m.preferred) {
          assert.ok(link.height >= 44 && link.left >= 0 && link.right <= m.innerWidth, `${where}: ${link.text} is a comfortable target on screen`);
          assert.deepEqual([link.target, link.rel], ["_blank", "noopener noreferrer"]);
        }
        assert.ok(m.credit.left >= 0 && m.credit.right <= m.innerWidth, `${where}: the copyright line is on screen`);
        assert.deepEqual(m.navLabels, ["Main", "Site", "VibhavOS on social media"], `${where}: navigation landmarks are labelled`);
        assert.ok(m.images.every((img) => img.hasAlt && img.loaded), `${where}: every image has an alt attribute and loads`);
        assert.equal(m.unnamedLinks, 0, `${where}: every link has a name`);

        // Crisp contrast for every run of text on the page.
        assert.deepEqual(await contrastFailures(run.page), [], `${where}: all text meets WCAG AA`);
      } finally { await close(run); }
    }
  }
});

test("keyboard: Tab goes through the header, the sign-in card, the demo, the plans, the questions and into the footer, each with a visible focus ring", { skip }, async () => {
  // Reduced motion shows the demo's first scene finished, so what can be focused does not change while Tab is pressed.
  const run = await open("/", { width: 1440, height: 900, reducedMotion: "reduce" });
  try {
    await ready(run.page);
    const expected = ["Pricing", "Apps", "Guarantee", "Log in", "Try VibhavOS",
      "Continue with Google", "Email", "Continue with email", "Privacy Policy", "Get the apps",
      "ChatThink things through", "How hot is Io's lava?", "Does Europa get heated the same way?",
      "Monthly", "Yearly", "Start free", "Get Plus", "Get Pro", "Get Max", "pricing page", ...QUESTIONS,
      "VibhavOS", "Email support", "Copy email", "Pricing"];
    const stops = [];
    for (let i = 0; i < expected.length; i += 1) {
      await run.page.keyboard.press("Tab");
      stops.push(await run.page.evaluate(() => {
        const el = document.activeElement; const style = getComputedStyle(el);
        // The demo is zoomed, and a zoomed element reports its lengths before the zoom: what is painted is the width times it.
        let zoom = 1; for (let node = el; node; node = node.parentElement) zoom *= Number(getComputedStyle(node).zoom) || 1;
        return { name: el.getAttribute("aria-label") || el.textContent.trim(), outline: `${style.outlineStyle} ${Math.round(parseFloat(style.outlineWidth) * zoom * 10) / 10}px ${style.outlineColor}` };
      }));
    }
    assert.deepEqual(stops.map((stop) => stop.name), expected);
    for (const stop of stops) assert.match(stop.outline, /^solid 2px /, `focus ring on ${stop.name}`);
    assert.deepEqual(run.problems, []);
    assert.deepEqual(run.httpErrors, []);
  } finally { await close(run); }
});

test("under the first screen: Yearly changes the prices, a question opens and closes, Copy email answers, and the header stays", { skip }, async () => {
  const run = await open("/", { width: 1475, height: 736, reducedMotion: "reduce" });
  const { page } = run;
  try {
    await ready(page);
    const yearly = page.getByRole("button", { name: "Yearly", exact: true });
    await yearly.click();
    assert.equal(await yearly.getAttribute("aria-pressed"), "true");
    const plus = page.locator('.home-plan[data-plan="plus"] .home-plan__price');
    assert.match(await plus.innerText(), /^\$49\.\d\d\s+per year, about \$\d+\.\d\d a month$/);
    await page.getByRole("button", { name: "Monthly", exact: true }).click();
    assert.match(await plus.innerText(), /^\$4\.99\s+per month$/);

    const question = page.getByRole("button", { name: QUESTIONS[0] });
    await question.click();
    assert.equal(await question.getAttribute("aria-expanded"), "true");
    await page.getByRole("region", { name: QUESTIONS[0] }).waitFor();
    assert.equal((await measure(page)).answersShown, 1);
    assert.deepEqual(await contrastFailures(page), [], "all text meets WCAG AA with an answer open");
    await question.click();
    assert.equal(await question.getAttribute("aria-expanded"), "false");

    const copy = page.locator(".site-footer__copy");
    await copy.click();
    await page.waitForFunction(() => /^(Copied|Use the email link)$/.test(document.querySelector(".site-footer__copy").textContent));
    assert.ok((await page.evaluate(() => window.scrollY)) > 0);
    assert.equal((await measure(page)).header.top, 0, "the header stays at the top while the page scrolls");
    assert.deepEqual(await page.evaluate(() => window.__csp), []);
    assert.deepEqual(run.problems, []);
    assert.deepEqual(run.httpErrors, []);
  } finally { await close(run); }
});

test("the download button names the visitor's system: Windows and Android get their app's page, a Mac is told it is coming, others keep Get the apps", { skip }, async () => {
  const generic = { tag: "A", text: "Get the apps", href: "/apps", logo: null };
  const cases = {
    windows: { tag: "A", text: "Get the app", href: "/vibhavgpt-windows", logo: "laptop" },
    android: { tag: "A", text: "Get the app", href: "/android", logo: "android-head.svg" },
    mac: { tag: "P", text: "App coming soon", href: null, logo: "laptop" },
    iphone: generic,
    linux: generic,
  };
  for (const [system, expected] of Object.entries(cases)) {
    const run = await open("/", { width: 1475, height: 736, reducedMotion: "reduce", userAgent: UA[system] });
    try {
      await ready(run.page);
      await run.page.waitForFunction(() => [...document.images].every((img) => img.loading === "lazy" || img.complete));
      // Android shows its owner's file, loaded; Windows and Mac show the plain laptop.
      const shown = await run.page.locator(".home-start__apps").evaluate((el) => {
        const logos = [...el.querySelectorAll("img.brand-logo")].filter((img) => img.getClientRects().length && img.naturalWidth > 0);
        const laptop = [...el.querySelectorAll("svg")].filter((svg) => svg.getBoundingClientRect().width === 18).map(() => "laptop");
        return { tag: el.tagName, text: el.textContent.trim(), href: el.getAttribute("href"), logo: [...logos.map((img) => img.getAttribute("src").replace("/brand/logos/", "")), ...laptop].join() || null };
      });
      assert.deepEqual(shown, expected, system);
      assert.ok((await measure(run.page)).hero.bottom <= 737, `${system}: still one screen`);
      assert.deepEqual(run.problems, [], system);
    } finally { await close(run); }
  }
  // Inside the Android or Windows app there is nothing to download.
  for (const initScript of ["window.Capacitor = { isNativePlatform: () => true };", "window.desktop = { isDesktop: true };"]) {
    const run = await open("/", { initScript });
    try {
      await ready(run.page);
      assert.equal(await run.page.locator(".home-start__apps").count(), 0, initScript);
    } finally { await close(run); }
  }
});

test("Microsoft and Discord are announced until the server reports them, then they are ordinary buttons", { skip }, async () => {
  for (const [providers, buttons, soon] of [
    [["google", "github"], ["google", "github"], ["microsoft", "discord"]],
    [["google", "github", "microsoft"], ["google", "github", "microsoft"], ["discord"]],
    [["google", "github", "microsoft", "discord"], ["google", "github", "microsoft", "discord"], []],
  ]) {
    const run = await open("/", { providers });
    try {
      await ready(run.page);
      assert.deepEqual(await run.page.locator(".home-start__provider").evaluateAll((els) => els.map((el) => el.dataset.provider)), buttons);
      const words = { microsoft: "Continue with MicrosoftSoon", discord: "DiscordSoon" };
      assert.deepEqual(await run.page.locator("[data-soon]").allTextContents(), soon.map((id) => words[id]));
      assert.deepEqual(await run.page.locator("[data-soon]").evaluateAll((els) => els.map((el) => (el.disabled && el.querySelector("img.brand-logo") ? el.dataset.soon : "enabled or unmarked"))), soon);
    } finally { await close(run); }
  }
});

test("on the narrowest phones every sign-in button still shows its whole logo and words", { skip }, async () => {
  for (const width of [320, 360, 390]) {
    const run = await open("/", { width, height: 800 });
    try {
      await ready(run.page);
      const buttons = await run.page.locator(".home-start__card button:not([type=submit])").evaluateAll((els) => els.map((el) => ({ logo: Math.round(el.querySelector("img.brand-logo").getBoundingClientRect().width), fits: el.scrollWidth <= el.clientWidth })));
      assert.equal(buttons.length, 3, `${width}: Google, Microsoft and Discord`);
      for (const button of buttons) assert.ok(button.logo >= 17 && button.fits, `${width}: ${JSON.stringify(button)}`);
    } finally { await close(run); }
  }
});

test("the sign-in card: a provider starts that provider's sign-in, and a typed address arrives on the sign-in page without being put in a URL", { skip }, async () => {
  const run = await open("/");
  const { page, base } = run;
  try {
    let sent = null;
    await page.route(`${base}/api/auth/sign-in/social`, (route) => {
      sent = route.request().postDataJSON();
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: `${base}/terms`, redirect: true }) });
    });
    await ready(page);
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await page.waitForURL(/\/terms$/);
    assert.deepEqual(sent, { provider: "google", callbackURL: `${base}/app`, errorCallbackURL: `${base}/app` });

    await page.goto(`${base}/`);
    await ready(page);
    await page.getByRole("textbox", { name: "Email" }).fill("avery@example.com");
    await page.getByRole("button", { name: "Continue with email" }).click();
    await page.waitForURL(/\/login$/);
    const field = page.locator('input[type="email"]');
    await field.waitFor();
    assert.equal(await field.inputValue(), "avery@example.com");
    assert.ok(run.requests.every((url) => !url.includes("avery")), "the address is never in a URL");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("vibhavgpt-entrance-email")), null, "and is forgotten once read");
  } finally { await close(run); }
});

test("Daybreak is the default under a dark system setting; Deep Space comes only from the reader's choice, and the choice is applied before first paint", { skip }, async () => {
  // Nothing stored + system dark → Daybreak.
  let run = await open("/", { width: 390, height: 844, colorScheme: "dark" });
  try {
    await ready(run.page);
    const m = await measure(run.page);
    assert.equal(m.theme, "light");
    assert.equal(m.bg, BG.light);
    assert.deepEqual(run.problems, []);
  } finally { await close(run); }
  // Chosen dark + system light → Deep Space.
  run = await open("/", { width: 390, height: 844, storedTheme: "dark", colorScheme: "light" });
  try {
    await ready(run.page);
    const m = await measure(run.page);
    assert.equal(m.theme, "dark");
    assert.equal(m.bg, BG.dark);
    assert.deepEqual(run.problems, []);
  } finally { await close(run); }
  // Chosen light + system dark → Daybreak.
  run = await open("/", { width: 390, height: 844, storedTheme: "light", colorScheme: "dark" });
  try {
    await ready(run.page);
    const m = await measure(run.page);
    assert.equal(m.theme, "light");
    assert.equal(m.bg, BG.light);
    assert.deepEqual(run.problems, []);
  } finally { await close(run); }
  // The boot script is inline in the head, before the styles and the module: no flash of the other sky.
  const html = fs.readFileSync(path.join(dist, "ice-preview/index.html"), "utf8");
  const boot = html.indexOf("vibhavgpt-theme-chosen");
  assert.ok(boot > 0 && boot < html.indexOf("<style>") && boot < html.indexOf('<script type="module"'), "the theme boot runs before first paint");
});

test("without script, the readable page is the whole entrance: the ways in, the plans, the answers and the footer", { skip }, async () => {
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    const run = await open("/", { width, height, javaScriptEnabled: false });
    const where = `${width}x${height} noscript`;
    try {
      await run.page.locator(".home-start__center").waitFor({ state: "visible", timeout: 15000 });
      await run.page.waitForTimeout(300);
      const m = await measure(run.page);
      assert.equal(m.theme, "light");
      assert.equal(m.hasScriptClass, false);
      assert.equal(m.text, STATIC_WORDS.join(" "), `${where}: the readable page says only the entrance's words`);
      assert.equal(m.h1.count, 1);
      assert.equal(m.h1.text, "Chat, study and create.");
      assert.equal(m.line.text, "Private AI that never trains on your data.");
      assert.deepEqual(m.buttons.map(({ text, href }) => ({ text, href })), STATIC_BUTTONS);
      assert.deepEqual(m.nav.map(({ text, href }) => ({ text, href })), headerLinks(width));
      assert.deepEqual(m.plans.map(({ name, price, cta, href }) => ({ name, price, cta, href })), PLANS);
      assert.equal(m.periodShown, false, `${where}: no period switch that could do nothing`);
      assert.deepEqual(m.questions, QUESTIONS);
      assert.equal(m.answersShown, QUESTIONS.length, `${where}: every answer can be read`);
      assert.deepEqual(m.footerLinks.map(({ text, href }) => ({ text, href })), FOOTER_LINKS);
      assert.equal(m.credit.text, "© 2026 Vibhav Thoota");
      assert.ok(m.mark.loaded && m.mark.naturalWidth > 0, `${where}: the brand mark loads`);
      assert.equal(m.scrollWidth, m.innerWidth, `${where}: no sideways scroll`);
      if (width >= 961) assert.ok(m.hero.bottom <= m.innerHeight + 1, `${where}: the ways in are on the first screen`);
      assert.deepEqual(await contrastFailures(run.page), [], `${where}: all text meets WCAG AA`);
      // Script execution is off, so the browser refuses the page's module scripts; that is the no-script case itself, not a failure of the page.
      assert.deepEqual(run.problems.filter((line) => !/^request failed: .*\.js \(csp\)$/.test(line)), [], `${where}: no console errors and no failed stylesheet, font or image`);
      assert.deepEqual(run.httpErrors, []);
    } finally { await close(run); }
  }
});

test("signed-in visitors go straight to chat and the entrance never paints", { skip }, async () => {
  const started = Date.now();
  const run = await open("/", { width: 1440, height: 900, signedIn: true });
  try {
    await run.page.waitForURL(/\/app\/chat$/, { timeout: 15000 });
    const elapsed = Date.now() - started;
    assert.equal(new URL(run.page.url()).pathname, "/app/chat");
    assert.ok(elapsed < 6000, `sent to chat without waiting on a timeout (${elapsed} ms)`);
    assert.equal(run.response.status(), 200);
    const state = await run.page.evaluate(() => ({
      painted: (() => { try { return sessionStorage.getItem("entrance-painted"); } catch { return "blocked"; } })(),
      hasEntrance: Boolean(document.querySelector(".home-start")),
      title: document.title,
      csp: window.__csp,
    }));
    assert.equal(state.painted, null, "the entrance never became visible, not even for one frame");
    assert.equal(state.hasEntrance, false, "the entrance is not in the app's page");
    assert.match(state.title, /VibhavOS/, "the app shell is what is on screen");
    assert.doesNotMatch(state.title, /Private AI Chat/, "not the homepage's title");
    assert.deepEqual(state.csp, [], "no CSP violations on the way to chat");
    // Only the fixture's unimplemented app APIs answer 404; the homepage, its assets and the session check all answered cleanly.
    assert.deepEqual(run.httpErrors.filter((line) => !/^404 \/api\/(?!auth\/get-session)/.test(line)), [], "no error responses for the page, its assets or the session check");
  } finally { await close(run); }
});

test("the retired addresses still land on the entrance", { skip }, async () => {
  for (const [from, to] of [["/home", "/"], ["/ice-preview/", "/"], ["/home/?utm_source=x", "/?utm_source=x"]]) {
    const run = await open(from);
    try {
      await ready(run.page);
      const landed = new URL(run.page.url());
      assert.equal(landed.pathname + landed.search, to, `${from} lands on ${to}`);
      const m = await measure(run.page);
      assert.equal(m.h1.text, "Chat, study and create.");
      assert.deepEqual(run.problems, []);
    } finally { await close(run); }
  }
});

// What a finished scene shows, for each of the four.
const SCENES = [
  { tab: /^Chat/, shows: "The result is hundreds of active volcanoes." },
  { tab: /^Study/, shows: "Here are four cards from your notes." },
  { tab: /^Build/, shows: "25:00" },
  { tab: /^Image/, shows: "The real Image workspace creates a new picture from your words." },
];

test("the demo is scripted: it calls nothing, and with reduced motion shows each workspace finished and readable", { skip }, async () => {
  for (const [width, height, theme] of [[320, 568, "light"], [390, 844, "dark"], [1440, 900, "light"], [1440, 900, "dark"]]) {
    const run = await open("/", { width, height, storedTheme: theme, reducedMotion: "reduce" });
    const { page } = run;
    const where = `${width}x${height} ${theme}`;
    const posts = [];
    page.on("request", (request) => { if (request.method() !== "GET") posts.push(`${request.method()} ${request.url()}`); });
    try {
      await ready(page);
      const demo = demoOf(page);
      assert.equal(await demo.getByText("Scripted demo", { exact: true }).count(), 1, `${where}: it says it is a demo`);
      await demo.getByText("Nothing here calls a model", { exact: false }).waitFor();
      assert.equal(await demo.getByRole("button", { name: /preview|Tour all/ }).count(), 0, `${where}: nothing plays by itself`);
      for (const scene of SCENES) {
        await demo.getByRole("tab", { name: scene.tab }).click();
        assert.equal(await demo.getByRole("tab", { name: scene.tab }).getAttribute("aria-selected"), "true");
        await demo.getByRole("tabpanel").getByText(scene.shows, { exact: false }).first().waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${where} ${scene.tab}: no sideways scroll`);
        await page.waitForTimeout(150);
        if (process.env.TOUR_SHOTS) await page.screenshot({ path: path.join(process.env.TOUR_SHOTS, `demo-${String(scene.tab).replace(/\W/g, "")}-${width}-${theme}.png`) });
        assert.deepEqual(await contrastFailures(page), [], `${where} ${scene.tab}: all text meets WCAG AA`);
      }
      assert.deepEqual(posts, [], `${where}: the demo sends nothing`);
      assert.ok(run.requests.every((url) => url.startsWith(run.base + "/")));
      // Which calls, not how many: the CI build is React's development build, which runs a mount effect twice.
      const calls = new Set(run.requests.map((url) => new URL(url).pathname).filter((pathname) => pathname.startsWith("/api/")));
      assert.deepEqual([...calls].sort(), ["/api/auth/get-session", "/api/sign-in-options", "/api/usage/policy"], `${where}: no other API call`);
      assert.deepEqual(run.httpErrors, []);
      assert.deepEqual(run.problems, []);
    } finally { await close(run); }
  }
});

// A transform paints the demo large and shrinks the picture, which blurs its text; zoom lays it out at its real size.
test("beside the sign-in card the demo is zoomed, not scaled by a transform, and keeps its sidebar", { skip }, async () => {
  for (const [width, height] of [[1280, 800], [1920, 1080]]) {
    const run = await open("/", { width, height, reducedMotion: "reduce" });
    try {
      await ready(run.page);
      const look = await run.page.evaluate(() => {
        const stage = document.querySelector(".home-start__demo");
        const demo = stage.querySelector(".pdemo");
        return { transform: getComputedStyle(demo).transform, zoom: Number(getComputedStyle(demo).zoom), sidebar: getComputedStyle(demo.querySelector(".pdemo-sidebar")).display, stage: stage.getBoundingClientRect().width, demo: demo.getBoundingClientRect().width };
      });
      assert.equal(look.transform, "none", `${width}px: no transform`);
      assert.ok(look.zoom > 0.5 && look.zoom < 1, `${width}px: zoomed to the column (${look.zoom})`);
      assert.notEqual(look.sidebar, "none", `${width}px: the sidebar stays`);
      assert.ok(Math.abs(look.demo - look.stage) <= 1, `${width}px: the demo fills its column (${look.demo} of ${look.stage})`);
    } finally { await close(run); }
  }
});

test("the demo plays on its own, pauses, and stops touring once the visitor picks a workspace", { skip }, async () => {
  const run = await open("/");
  const { page } = run;
  try {
    await ready(page);
    const demo = demoOf(page);
    const panel = demo.getByRole("tabpanel");
    const before = await panel.innerText();
    await page.waitForFunction((text) => document.querySelector('[role="tabpanel"]').innerText !== text, before, { timeout: 10000 });
    await demo.getByRole("button", { name: "Pause the preview" }).click();
    await demo.getByRole("button", { name: "Play the preview" }).waitFor();
    await page.waitForTimeout(400);
    const held = await panel.innerText();
    await page.waitForTimeout(2500);
    assert.equal(await panel.innerText(), held, "paused means paused");
    await demo.getByRole("button", { name: "Play the preview" }).click();
    await page.waitForFunction((text) => document.querySelector('[role="tabpanel"]').innerText !== text, held, { timeout: 10000 });
    await demo.getByRole("tab", { name: /^Study/ }).click();
    await demo.getByRole("button", { name: "Tour all four" }).waitFor();
    // Arrow keys move between the four.
    await demo.getByRole("tab", { name: /^Study/ }).press("ArrowRight");
    assert.equal(await demo.getByRole("tab", { name: /^Build/ }).getAttribute("aria-selected"), "true");
    assert.deepEqual(run.problems, []);
  } finally { await close(run); }
});
