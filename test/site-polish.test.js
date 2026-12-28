import { createHash } from "node:crypto";
/**
 * Homepage, Settings, footer and pricing polish (2026-11-26). What each change promises, checked as data, rendered markup, declared CSS and
 * the build plugin's output, without a browser (the screenshots and measurements in the PR cover how it looks and runs).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { declarations, readCss } from "./support/css-rules.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FE = path.join(ROOT, "frontend");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

// Pixel size of a PNG or WebP file, from its header.
function pixels(file) {
  const b = fs.readFileSync(file);
  if (b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return [b.readUInt32BE(16), b.readUInt32BE(20)];
  const kind = b.subarray(12, 16).toString();
  if (kind === "VP8X") return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (kind === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  const v = b.readUInt32LE(21);
  return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1];
}

// ---- Homepage theme boot (2026-12-24) ---------------------------------------------------------------------------------------------------
test("homepage theme boot: the saved sky runs in the head before the page's own styles and scripts, Daybreak is the default", async () => {
  const { default: config } = await load("frontend/vite.config.js");
  const plugin = (config.plugins ?? []).flat().find((item) => item?.name === "vibhav-appearance-head");
  assert.ok(plugin, "the appearance plugin");
  const result = plugin.transformIndexHtml("<html><head></head><body></body></html>", { filename: path.join(FE, "ice-preview", "index.html") });
  const boot = fs.readFileSync(path.join(FE, "src/theme/appearance-boot.js"), "utf8");
  assert.equal(result.tags.length, 1);
  assert.equal(result.tags[0].tag, "script");
  assert.equal(result.tags[0].injectTo, "head-prepend", "before the page's own styles and scripts, so there is no flash");
  assert.equal(result.tags[0].children, boot);
  const page = read("frontend/ice-preview/index.html");
  assert.match(page, /<html lang="en" data-theme="light">/, "Daybreak is the default without script");
  assert.match(page, /:root\[data-theme="dark"\] \{[\s\S]*?--home-bg: #0b0f17;/, "Deep Space has its own tokens");
  assert.match(page, /@font-face\{font-family:"Inter Variable";[^}]*\/fonts\/v1\/inter\/inter-latin-wght-normal\.woff2/);
  assert.doesNotMatch(page, /fonts\.googleapis|fonts\.gstatic/);
});

// ---- 5. The Settings backdrop: HoloMosaic (Batch 3B, #33) ----------------------------------------------------------------------------
test("Settings backdrop: HoloMosaic, only where the backdrop shows; under the panel; takes no clicks; still with reduced motion", async () => {
  const { SETTINGS_BACKDROP_WIDE_QUERY } = await load("frontend/src/settings-backdrop-rules.js");
  assert.equal(SETTINGS_BACKDROP_WIDE_QUERY, "(min-width: 761px)", "the panel goes full screen at 760px and below, so nothing is drawn there");
  const css = readCss("frontend/src/settings.css");
  const backdrop = declarations(css, '.workspace[data-page="settings"] .settings-backdrop');
  assert.equal(backdrop["pointer-events"], "none");
  assert.equal(backdrop["z-index"], "0");
  const layout = declarations(css, '.workspace[data-page="settings"] .settings__layout');
  assert.equal(layout.position, "relative");
  assert.equal(layout["z-index"], "1", "the panel sits above the effect");
  const component = read("frontend/src/components/SettingsBackdrop.jsx");
  assert.match(component, /import HoloBackdrop from "\.\/holo\/HoloBackdrop\.jsx";/);
  assert.doesNotMatch(component, /SplashCursor|keydown|keyup/, "the splash cursor is gone, and typing is unaffected");
  assert.match(read("frontend/src/App.jsx"), /<main className="page settings">\s*\{\/\*[^*]*\*\/\}\s*<SettingsBackdrop \/>/);
  assert.equal(fs.existsSync("frontend/src/components/SettingsSplash.jsx"), false);
});

test("HoloMosaic: the upstream source unchanged with its licence; the wrapper loads it lazily, never takes input, and has a still fallback", async () => {
  const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.equal(sha("frontend/src/components/holo/HoloMosaic.jsx"), "02c6a2c14caac809e71ddd4882b1ae11df5909a70eccf8f359577400aee08df8", "React Bits' file, byte for byte");
  assert.equal(sha("frontend/src/components/holo/HoloMosaic.css"), "35c44a2972d4306d21795d8cd58da8086fee2e69b3519e46b2a83b60d4d8ae27");
  assert.match(read("frontend/src/components/holo/HoloMosaic.LICENSE.md"), /MIT \+ Commons Clause[\s\S]*Copyright \(c\) 2026 David Haz/);
  assert.match(read("THIRD_PARTY_NOTICES.md"), /## HoloMosaic background \(React Bits\)/);
  const wrapper = read("frontend/src/components/holo/HoloBackdrop.jsx");
  assert.match(wrapper, /const HoloMosaic = lazy\(\(\) => import\("\.\/HoloMosaic\.jsx"\)\);/, "loaded only where it is shown");
  const css = readCss("frontend/src/components/holo/HoloBackdrop.css");
  assert.equal(declarations(css, ".holo-backdrop")["pointer-events"], "none");
  assert.ok(declarations(css, '.holo-backdrop[data-fallback][data-theme-sky="light"]').background, "a still gradient without WebGL 2");
  assert.ok(declarations(css, '.holo-backdrop[data-fallback][data-theme-sky="dark"]').background);
  const { holoSettings, softwareRenderer } = await load("frontend/src/components/holo/holo-settings.js");
  assert.match(wrapper, /getContext\("webgl2", \{ failIfMajorPerformanceCaveat: true \}\)/, "a context the browser would draw in software is refused");
  for (const name of ["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), SwiftShader driver)", "llvmpipe (LLVM 15.0.7, 256 bits)", "Microsoft Basic Render Driver"]) assert.equal(softwareRenderer(name), true, name);
  for (const name of ["ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)", "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)", "Adreno (TM) 740"]) assert.equal(softwareRenderer(name), false, name);
  {
    const light = holoSettings({ theme: "light", reduced: false, coarse: false });
    assert.deepEqual([light.color, light.metalColor, light.lightMode, light.tileSize, light.gap, light.scatter, light.tilt, light.saturation, light.intensity, light.ripple, light.glitter, light.sheen, light.grain, light.speed, light.spectrum], ["#ffffff", "#6b7280", true, 1, 0.08, 0.3, 0.35, 0.1, 1.4, 0.6, 0.85, 0.8, 0.08, 0.5, "full"], "the owner's light configuration exactly");
    const still = holoSettings({ theme: "dark", reduced: true, coarse: false });
    assert.deepEqual([still.paused, still.intro, still.mouseInteraction, still.flipOnClick, still.lightMode], [true, false, false, false, false], "reduced motion: one still frame, no pointer response");
    assert.equal(holoSettings({ theme: "dark", reduced: false, coarse: true }).dpr, 1, "touch screens draw at 1x");
  }
});

// ---- 6. One footer -----------------------------------------------------------------------------------------------------------------------
test("one footer on the static pages: the shared markup; Copy email sits beside the support link; network names never wrap", async () => {
  const { siteFooterInner } = await load("frontend/src/site-footer.js");
  const html = siteFooterInner();
  assert.match(html, /<span class="site-footer__contact"><a class="site-footer__support" href="mailto:support@vibhavgpt\.com">Email support<\/a><button type="button" class="site-footer__copy" aria-live="polite" onclick="[^"]+">Copy email<\/button><\/span>/);
  assert.match(html, /navigator\.clipboard\.writeText\('support@vibhavgpt\.com'\)/);
  assert.match(html, /<img src="\/brand\/vibhavgpt-icon-64\.png"/, "the logo");
  assert.match(html, /<span class="social-links__label">Instagram<\/span>/);
  const css = readCss("frontend/src/site-footer.css");
  assert.equal(declarations(css, ".site-footer__social .social-links__label")["white-space"], "nowrap");
  assert.equal(declarations(css, ".site-footer__copy")["min-height"], "var(--hit-min, 44px)", "a 44px touch target");
  // Every static page carries exactly the shared footer (the web entrance renders the same markup: ice-preview/src/HomeSections.tsx).
  for (const page of ["account-deletion.html", "home/index.html", "apps/index.html", "sources/index.html", "android/index.html", "vibhavgpt-windows/index.html"]) {
    assert.ok(read(`frontend/public/${page}`).includes(`<!-- site-footer:start --><footer class="site-footer">${html}</footer><!-- site-footer:end -->`), page);
  }
});

// ---- 7. The support address is always a link ---------------------------------------------------------------------------------------------
test("support address: links have neutral labels and no page shows the address", async () => {
  const { emailParts, linkEmailsHtml, SUPPORT_MAILTO } = await load("frontend/src/support-email.js");
  assert.equal(SUPPORT_MAILTO, "mailto:support@vibhavgpt.com");
  assert.deepEqual(emailParts("For help, email support@vibhavgpt.com."), [{ text: "For help, email " }, { email: "support@vibhavgpt.com" }, { text: "." }]);
  assert.deepEqual(emailParts("No address here."), [{ text: "No address here." }]);
  assert.equal(linkEmailsHtml("Write to support@vibhavgpt.com &amp; wait."), 'Write to <a href="mailto:support@vibhavgpt.com">VibhavOS Support</a> &amp; wait.');
  // The static FAQ the build writes links the address in its answers.
  const { detailsHtml } = await load("frontend/scripts/public-html.js");
  const faq = detailsHtml("/account-deletion").faq;
  assert.ok(faq.includes('<a href="mailto:support@vibhavgpt.com">VibhavOS Support</a>'));
  // Visible text of every hand-written page: scripts (structured data) and tags removed, the address must not remain.
  const visible = (html) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");
  for (const page of ["public/account-deletion.html", "public/apps/index.html", "public/sources/index.html", "public/android/index.html", "public/vibhavgpt-windows/index.html", "public/home/index.html", "pricing.html", "terms.html", "privacy.html", "guarantee.html"]) {
    assert.doesNotMatch(visible(read(`frontend/${page}`)), /support@vibhavgpt\.com/, page);
  }
  // React pages render policy and FAQ sentences through EmailText; the one hard-coded sentence in the app is a link.
  assert.match(read("frontend/src/Legal.jsx"), /<p><EmailText text=\{body\} \/><\/p>/);
  assert.match(read("frontend/src/components/PublicPageDetails.jsx"), /<p><EmailText text=\{answer\} \/><\/p>/);
  assert.match(read("frontend/src/App.jsx"), /contact <a href="mailto:support@vibhavgpt\.com">VibhavOS Support<\/a>\.<\/Banner>/);
});

// ---- 8. Pricing cards ------------------------------------------------------------------------------------------------------------------
test("pricing cards: restyled only, with every plan's words and the checkout untouched; actions are 44px targets", async () => {
  const app = read("frontend/src/App.jsx");
  // The card markup and the purchase call are as they were.
  assert.match(app, /<article className="plan rate-card__plan" key=\{plan\.id\} data-current=\{current \|\| undefined\} data-featured=\{plan\.featured \|\| undefined\}>/);
  assert.match(app, /onClick=\{\(\) => purchase\(plan\.id\)\}/);
  const css = readCss("frontend/src/plans-clean.css");
  assert.equal(declarations(css, "main.pricing .plans .plan .btn")["min-height"], "var(--hit-min, 44px)");
  assert.equal(declarations(css, "main.pricing .plans .plan > .btn").width, "100%");
  assert.match(declarations(css, "main.pricing .plans .plan[data-featured]")["border-color"], /var\(--color-accent\)/);
  assert.equal(declarations(css, "main.pricing .plans .plan[data-current]")["border-color"], "var(--color-accent)");
  // No hover movement for readers who asked for less motion.
  assert.equal(declarations(css, "main.pricing .plans .plan", { media: "(prefers-reduced-motion: reduce)" }).transition, "none");
  assert.deepEqual(declarations(css, "main.pricing .plans .plan:hover", { media: "(prefers-reduced-motion: reduce)" }), {});
});

test("the readable HTML for search engines follows the page's order: header, headline, privacy line, actions, plans, then the footer", async () => {
  const { homeStaticHtml } = await load("frontend/scripts/home-static.js");
  const { siteFooterInner } = await load("frontend/src/site-footer.js");
  const copy = await load("frontend/ice-preview/src/home-copy.ts");
  const html = homeStaticHtml(copy, { more: '<div class="home-more"></div>', footer: `<footer class="site-footer">${siteFooterInner()}</footer>` });
  const at = (needle) => html.indexOf(needle);
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1, "one h1");
  for (const img of html.match(/<img\b[^>]*>/g) ?? []) assert.match(img, /\salt="/, "every image has alt text");
  const order = [
    at('<img class="home-start__mark"'), at("<span class=\"home-start__name\">VibhavOS</span>"), at('href="/pricing">Pricing</a>'),
    at('href="/login">Log in</a>'), at('href="/signup">Try VibhavOS</a>'), at('<h1 class="home-start__headline">Chat, study and create.</h1>'),
    at('<p class="home-start__line">Private AI that never trains on your data.</p>'), at('href="/login">Sign in</a>'), at('href="/signup">Create account</a>'),
    at('href="/apps">Get the apps</a>'), at('<div class="home-more">'), at('<footer class="site-footer">'), at("© 2026 Vibhav Thoota"),
  ];
  assert.ok(order.every((index) => index > 0), JSON.stringify(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // The old showcase sections are never written into the readable page.
  for (const gone of ["static-models", "static-study", "static-chat", "static-closing", "Showcase"]) assert.ok(!html.includes(gone), `no ${gone}`);
});
