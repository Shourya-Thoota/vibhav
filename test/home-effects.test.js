import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// The static homepage and its one lazy effect, the model showcase. This file reads source and build output; the behaviour in real
// browsers is in browser-home-redesign.test.js and browser-orbit-showcase.test.js.
//
// The homepage was redesigned on 2026-11-20: a slim header, one ember hero, the model showcase directly under it, the Study and Build
// stories, a closing call to action and the footer. The glass logo reveal, the fluid background, the features slideshow and the
// Tailwind sheet that served only the logo were removed with the old page.
const root = path.resolve(import.meta.dirname, "..");
const frontend = path.join(root, "frontend");
const read = (file) => fs.readFileSync(path.join(frontend, file), "utf8");
const dist = path.join(frontend, "dist");
const built = fs.existsSync(path.join(dist, "home/index.html"));
const home = () => read("public/home/index.html");

test("the removed effects are gone with their files, and nothing still imports them", () => {
  for (const file of ["src/components/ui/liquid-glass-logo-reveal.tsx", "src/components/ui/splash-cursor.jsx", "src/components/ui/splash-cursor.css", "src/splash-cursor-island.jsx", "src/splash-cursor-island.d.ts", "src/home-effects.css"]) {
    assert.equal(fs.existsSync(path.join(frontend, file)), false, `${file} is removed`);
  }
  const effects = read("src/home-effects.tsx");
  assert.doesNotMatch(effects, /liquid-glass|splash-cursor|home-effects\.css|GlassReveal/, "the effects module loads only the showcase");
  assert.match(effects, /import\("\.\/orbit-showcase-island"\)/);
  // No stylesheet opts in to Tailwind any more.
  for (const file of fs.readdirSync(path.join(frontend, "src"), { recursive: true }).filter((f) => String(f).endsWith(".css"))) {
    assert.doesNotMatch(read(path.join("src", String(file))), /@import "tailwindcss|@source inline/, `${file} does not opt in to Tailwind`);
  }
  assert.ok(fs.existsSync(path.join(frontend, "src/lib/utils.ts")), "shadcn's cn helper stays at @/lib/utils");
});

test("the logo is the VibhavGPT mark already in the repository, with transparency", () => {
  const file = path.join(frontend, "public/brand/vibhavgpt-icon-512.png");
  const png = fs.readFileSync(file);
  assert.equal(png.subarray(1, 4).toString("ascii"), "PNG");
  assert.equal(png.readUInt32BE(16), 512, "512 wide");
  assert.equal(png.readUInt32BE(20), 512, "512 tall");
  assert.equal(png[25], 6, "RGBA");
});

test("licence notices: the showcase's are kept; the removed components' are gone, with a note saying why", () => {
  const licences = read("src/components/ui/LICENSES.md");
  assert.match(licences, /## `orbit-showcase\.tsx`/);
  assert.match(licences, /GSAP 3\.15\.1/);
  assert.doesNotMatch(licences, /^## `(liquid-glass-logo-reveal\.tsx|splash-cursor\.jsx)/m, "no section for a component that is not here");
  assert.match(licences, /were removed with the homepage redesign of 2026-11-20/);
});

test("the homepage: header, hero, the model showcase, Study, Build, the closing call to action, then the footer", () => {
  const page = home();
  assert.equal((page.match(/data-home-effect=/g) ?? []).length, 1, "the model showcase is the only effect");
  assert.equal((page.match(/<div [^>]*data-home-effect="orbit-showcase"/g) ?? []).length, 1);
  assert.equal((page.match(/<!-- home-effects -->/g) ?? []).length, 1, "the build injects the boot script here");
  assert.doesNotMatch(page, /home-effects-boot|homeEffects/, "the source names no hashed file");

  const at = (re) => { const m = page.match(re); assert.ok(m, `${re} is on the page`); return m.index; };
  const order = [at(/<header class="site-header"/), at(/<section class="hero"/), at(/<section class="orbits"/), at(/<section class="story" id="study"/), at(/<section class="story story--flip" id="build"/), at(/<section class="closing"/), at(/<footer class="site-footer"/)];
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "header, hero, models, Study, Build, closing, footer");
  assert.equal((page.match(/<section\b/g) ?? []).length, 5, "five sections");

  // The old page is gone: the glass logo, the fluid background, the features slideshow, the glass pill nav and the rim lens.
  assert.doesNotMatch(page, /logo-reveal|splash-cursor|splash-bg|hero__mark|id="showcase"|class="presenter|slide__art|lg-lens|class="nav lg|class="sheet/, "no trace of the old homepage");
  assert.doesNotMatch(page, /cloudflare|STK Bureau|Aper[cç]u/i, "no reference site's names or fonts");

  // The header's links are real: in-page sections and existing pages.
  const nav = page.match(/<nav class="site-nav"[\s\S]*?<\/nav>/)[0];
  assert.match(nav, /<a href="#models">Models<\/a><a href="#study">Study<\/a><a href="#build">Build<\/a><a href="\/pricing">Pricing<\/a><a href="\/apps">Apps<\/a>/);
  for (const id of ["models", "study", "build"]) assert.match(page, new RegExp(`<section [^>]*id="${id}"`), `#${id} is a section`);

  // The hero: the one h1, the copy, one white call to action to the signup flow.
  const hero = page.match(/<section class="hero"[\s\S]*?<\/section>/)[0];
  assert.equal((hero.match(/<h1\b/g) ?? []).length, 1);
  assert.match(hero, /<h1 id="hero-title">Think, study, and build with AI that respects your privacy\.<\/h1>/);
  assert.match(hero, /No ads\. We never sell your data or train on your chats\./);
  assert.deepEqual([...hero.matchAll(/<a\b[^>]*>([^<]+)<\/a>/g)].map((m) => m[1]), ["Get started free"], "one call to action");
  assert.match(hero, /<a class="hero__cta" href="\/signup" id="hero-start">Get started free<\/a>/);

  // The stories: real captures, sized and lazy, one per theme, with the other theme's hidden so it is never fetched.
  for (const id of ["study", "build"]) for (const theme of ["light", "dark"]) {
    assert.match(page, new RegExp(`<img class="story__art story__art--${theme}" src="/home/artwork/story-${id}-${theme}\\.webp" width="960" height="\\d+" alt="[^"]{40,}" loading="lazy" decoding="async">`), `${id}: a sized, lazy ${theme} capture`);
    assert.ok(fs.existsSync(path.join(frontend, `public/home/artwork/story-${id}-${theme}.webp`)), `${id}-${theme} capture exists`);
  }
  assert.match(page, /:root\[data-theme="light"\] \.story__art--dark,:root:not\(\[data-theme="light"\]\) \.story__art--light\{display:none\}/);
  assert.match(page, /html\.save-data \.story__art\{display:none\}/, "readers who save data get no pictures");
  assert.match(page, /Example project, shown in Build's Preview/, "the Build capture is labelled as an example");
  assert.match(page, /Not every request works on the first try/, "and the page does not promise every prompt succeeds");
  // The old slideshow pictures are not shipped any more.
  const art = fs.readdirSync(path.join(frontend, "public/home/artwork")).sort();
  assert.deepEqual(art, ["story-build-dark.webp", "story-build-light.webp", "story-study-dark.webp", "story-study-light.webp"]);
});

test("the homepage paints one flat paper and turns the shared wash off, on this page only; the theme keeps its wash for every other page", () => {
  const theme = read("src/theme/vibhav.css");
  for (const token of ["--page-wash", "--page-wash-calm"]) {
    assert.equal((theme.match(new RegExp(`^\\s*${token}:`, "gm")) ?? []).length, 2, `${token} is defined once per theme`);
  }
  const layer = theme.match(/body::before \{([^}]*)\}/)[1];
  assert.match(layer, /position: fixed/);
  assert.match(layer, /z-index: -1/);
  assert.match(layer, /pointer-events: none/);
  assert.match(theme, /body:has\(\.workspace\)::before \{ background: var\(--page-wash-calm\); \}/, "Chat and Study get the calm wash");
  for (const shell of ["body", ".workspace", ".legal", ".boot", ".auth", ".survey", ".pricing-page"]) assert.ok(theme.includes(`:root:root:root ${shell}`), `${shell} lets the wash through`);
  assert.equal((theme.match(/^\s*--color-accent-text:/gm) ?? []).length, 2, "--color-accent-text is defined once per theme");
  const page = home();
  assert.match(page, /\/theme\/vibhav\.css/, "the homepage takes the same tokens as the app");
  assert.match(page, /body::before\{display:none\}/, "the homepage turns the wash off for itself");
  assert.match(page, /:root:root:root body\{background-color:var\(--home-paper\)\}/, "and paints its own paper");
});

test("the build injects the tiny boot script, and the showcase loads without the app bundle", { skip: !built && "frontend/dist is not built" }, () => {
  const page = fs.readFileSync(path.join(dist, "home/index.html"), "utf8");
  assert.ok(!page.includes("<!-- home-effects -->"), "the marker is replaced");
  const boot = page.match(/<script type="module" crossorigin src="\/(assets\/homeEffects-[A-Za-z0-9_-]+\.js)"><\/script>/);
  assert.ok(boot, "the boot script is injected into the built homepage");
  const bootSource = fs.readFileSync(path.join(dist, boot[1]), "utf8");
  assert.ok(bootSource.length < 3000, `the boot script is ${bootSource.length} bytes`);
  assert.ok(bootSource.includes("data-home-effect") && bootSource.includes("IntersectionObserver") && bootSource.includes("700px 0px"), "it loads the showcase when it nears the viewport");
  assert.ok(bootSource.includes("saveData"), "and respects a reader who saves data");
  assert.equal(fs.existsSync(path.join(dist, ".vite")), false, "the build manifest is not served");
  const effects = bootSource.match(/assets\/(home-effects-[A-Za-z0-9_-]+\.js)/)[1];
  const chunk = fs.readFileSync(path.join(dist, "assets", effects), "utf8");
  assert.doesNotMatch(bootSource + chunk, /main-[A-Za-z0-9_-]+\.js/, "no import of the app bundle");
  assert.ok(chunk.length < 2000, `the effects module is ${chunk.length} bytes: it only loads the showcase`);
  assert.equal(fs.readdirSync(path.join(dist, "assets")).filter((f) => /^home-effects-.*\.css$/.test(f) || /^splash-cursor/.test(f) || /liquid-glass/.test(f)).length, 0, "no stylesheet or chunk for the removed effects");
});
