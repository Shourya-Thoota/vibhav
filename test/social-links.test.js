import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SOCIAL_ACCOUNTS, SOCIAL_MARK_PATHS, SOCIAL_MARKS, socialLinkName, socialLinksMarkup, sourcesSocialHtml, SOURCES_SOCIAL } from "../frontend/src/social-links.js";
import { FOOTER_ICONS, FOOTER_LINKS, FOOTER_SOCIAL, siteFooterHtml, siteFooterInner } from "../frontend/src/site-footer.js";
import { STATIC_PUBLIC_PAGES, expectedPage } from "../scripts/sync-site-footer.mjs";

// VibhavGPT's social accounts (2026-11-26, the owner's full list): eight accounts with these exact addresses, each with its current
// official mark, shown by one SocialLinks list everywhere. Nothing else is guessed or added.
const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");

const EXPECTED = [
  ["Reddit", "https://www.reddit.com/user/VibhavGPT/"],
  ["X", "https://x.com/vibhavgpt"],
  ["Instagram", "https://www.instagram.com/vibhavgpt.ai"],
  ["Threads", "https://www.threads.com/@vibhavgpt.ai"],
  ["Bluesky", "https://bsky.app/profile/vibhavgpt.bsky.social"],
  ["Facebook", "https://facebook.com/vibhavgpt"],
  ["YouTube", "https://youtube.com/@vibhavthoota"],
  ["GitHub", "https://github.com/Shourya-Thoota/vibhavos"],
];
const linksIn = (html) => [...html.matchAll(/<a class="social-links__link" ([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attributes, inner]) => ({
  href: attributes.match(/href="([^"]+)"/)?.[1],
  target: attributes.match(/target="([^"]+)"/)?.[1],
  rel: attributes.match(/rel="([^"]+)"/)?.[1],
  label: attributes.match(/aria-label="([^"]+)"/)?.[1],
  text: inner.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").trim(),
  svg: inner.match(/<svg[^>]*>/)?.[0] ?? "",
}));

test("the eight accounts, exactly as the owner gave them, in that order", () => {
  assert.deepEqual(SOCIAL_ACCOUNTS.map((account) => [account.label, account.href]), EXPECTED);
  assert.equal(FOOTER_SOCIAL, SOCIAL_ACCOUNTS, "the footer uses the same list");
});

test("all eight links render with the exact URLs, each named, opening in a new tab safely, with its mark", () => {
  for (const [where, html] of [["SocialLinks", socialLinksMarkup()], ["the shared footer", siteFooterInner()]]) {
    const links = linksIn(html);
    assert.deepEqual(links.map((link) => [link.text, link.href]), EXPECTED, where);
    for (const link of links) {
      assert.equal(link.label, `VibhavOS on ${link.text} (opens in a new tab)`, `${where}: ${link.text} has an aria-label`);
      assert.equal(link.target, "_blank");
      assert.equal(link.rel, "noopener noreferrer");
      // One size, a monochrome fill that follows the text colour (and so the theme), decorative.
      assert.match(link.svg, /viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"/);
      assert.doesNotMatch(link.svg, /stroke=/);
    }
  }
  for (const account of SOCIAL_ACCOUNTS) assert.equal(socialLinkName(account), `VibhavOS on ${account.label} (opens in a new tab)`);
});

test("the marks are the copied simple-icons files, path for path, and nothing is hotlinked", () => {
  for (const account of SOCIAL_ACCOUNTS) {
    const file = read(`frontend/src/social-icons/${account.id}.svg`);
    assert.match(file, new RegExp(`<title>${account.label}</title>`), `${account.id}.svg is the ${account.label} mark`);
    assert.equal(file.match(/<path d="([^"]+)"/)[1], SOCIAL_MARK_PATHS[account.id], `${account.id}: the same path as the file`);
    assert.ok(SOCIAL_MARKS[account.id].includes(SOCIAL_MARK_PATHS[account.id]));
    assert.equal(FOOTER_ICONS[account.id], SOCIAL_MARKS[account.id]);
  }
  assert.match(read("frontend/src/social-icons/README.md"), /CC0 1\.0/);
  assert.doesNotMatch(read("frontend/src/social-links.js"), /<img|https?:\/\/[^"']*\.(?:svg|png)/i, "no image is loaded from the web");
  assert.equal(JSON.parse(read("frontend/package.json")).dependencies?.["simple-icons"], undefined, "only the eight files are copied; the package is not a dependency");
});

test("no other Reddit address, and no other social address, anywhere in the frontend source", () => {
  const allowed = new Set(EXPECTED.map(([, href]) => href));
  const reddit = [];
  const others = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (!["node_modules", "dist", "fonts", "brand", "artwork", "models", "planets"].includes(entry.name)) walk(rel); continue; }
      if (!/\.(html|js|jsx|ts|tsx|json|txt|xml|md)$/.test(entry.name)) continue;
      const text = read(rel);
      for (const match of text.matchAll(/https?:\/\/(?:[a-z0-9-]+\.)*(?:reddit\.com|redd\.it)[^"'`\s<)]*/gi)) if (match[0] !== EXPECTED[0][1]) reddit.push(`${rel}: ${match[0]}`);
      for (const match of text.matchAll(/https?:\/\/(?:www\.)?(?:instagram\.com|x\.com|twitter\.com|bsky\.app|facebook\.com|threads\.(?:net|com)|youtube\.com\/@)[^"'`\s<)]*/gi)) if (!allowed.has(match[0])) others.push(`${rel}: ${match[0]}`);
    }
  };
  for (const dir of ["frontend/src", "frontend/public", "frontend/ice-preview", "frontend/scripts"]) walk(dir);
  for (const file of fs.readdirSync(path.join(root, "frontend")).filter((name) => name.endsWith(".html"))) {
    for (const match of read(`frontend/${file}`).matchAll(/https?:\/\/(?:[a-z0-9-]+\.)*(?:reddit\.com|redd\.it)[^"'`\s<)]*/gi)) if (match[0] !== EXPECTED[0][1]) reddit.push(`${file}: ${match[0]}`);
  }
  assert.deepEqual(reddit, [], "only https://www.reddit.com/user/VibhavGPT/, and no /s/ share link");
  assert.deepEqual(others, [], "every social address is one of the eight");
});

test("one SocialLinks list: the React pages and the static pages all render it; no second copy remains", async () => {
  for (const rel of STATIC_PUBLIC_PAGES) {
    const html = read(`frontend/public/${rel}`);
    assert.equal(await expectedPage(html), html, `${rel}: in sync (node scripts/sync-site-footer.mjs)`);
    assert.equal(html.split(siteFooterHtml()).length - 1, 1, `${rel}: the footer once`);
    assert.equal((html.match(/<footer\b/g) ?? []).length, 1, `${rel}: no second footer`);
    assert.match(html, /<link rel="stylesheet" href="\/theme\/site-footer\.css" \/>/);
    assert.equal(html.split(socialLinksMarkup()).length - 1, 1, `${rel}: the social list once`);
  }
  assert.match(read("frontend/src/components/SiteFooter.jsx"), /dangerouslySetInnerHTML=\{\{ __html: siteFooterInner\(\) \}\}/);
  assert.match(read("frontend/src/components/SocialLinks.tsx"), /__html: socialLinksMarkup\(/);
  assert.equal(siteFooterInner().split(socialLinksMarkup()).length - 1, 1, "the shared footer carries the social list once");
  for (const gone of ["frontend/ice-preview/src/components/SocialFooterLinks.tsx", "frontend/ice-preview/src/components/socialIcons.tsx", "frontend/ice-preview/src/components/SiteFooter.tsx"]) assert.equal(fs.existsSync(path.join(root, gone)), false, `${gone} is gone`);
  // The web entrance at / carries this same footer, social row included, rather than a copy of its own.
  assert.match(read("frontend/ice-preview/src/HomeSections.tsx"), /<footer className="site-footer" dangerouslySetInnerHTML=\{\{ __html: siteFooterInner\(\) \}\} \/>/);
  assert.match(read("frontend/ice-preview/src/App.tsx"), /<HomeFooter \/>/);
  assert.equal((read("frontend/src/Legal.jsx").match(/<SiteFooter \/>/g) ?? []).length, 2, "the Guarantee and both legal documents");
  assert.match(read("frontend/src/App.jsx"), /\{publicPreview && <SiteFooter \/>\}/, "the pricing page");
  assert.deepEqual(FOOTER_LINKS.map((link) => link.label), ["Pricing", "Apps", "Android", "Windows", "The VibhavOS Guarantee", "Sources", "Source code", "Privacy Policy", "Terms of Service", "Account deletion", "Vibhav Thoota", "About VibhavOS"]);
});

test("each footer link is a 44px target, names never wrap, and the footer names its colours once", () => {
  const css = read("frontend/src/site-footer.css").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const selector of [".site-footer__links a", ".site-footer__social a", ".site-footer__mark", ".site-footer__support"]) {
    assert.match(css, new RegExp(`${selector.replaceAll(".", "\\.")} \\{[^}]*min-height: var\\(--hit-min, 44px\\)`), `${selector} is a 44px target`);
  }
  assert.match(css, /\.site-footer__social \.social-links__label \{ white-space: nowrap;/);
  assert.match(css, /\.site-footer__social svg \{[^}]*width: 18px; height: 18px;/, "one size");
  // The band is dark in both themes, so its colours are its own: named once as --sf- values, then only referred to.
  assert.doesNotMatch(css.replace(/--sf-[a-z]+:[^;]+;/g, ""), /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i, "no raw colour outside the --sf- values: the marks take the footer's text colour");
  const app = read("frontend/src/App.jsx");
  assert.equal(app.match(/<SiteFooter className="site-footer--in-app" \/>/g)?.length, 1, "Usage keeps the shared footer; Settings does not");
});

test("the Sources page's Social section lists the same eight accounts with the same marks, and its copy names them", async () => {
  const page = read("frontend/public/sources/index.html");
  assert.ok(page.includes(sourcesSocialHtml("    ")), "the page carries exactly the generated section");
  assert.equal(page.split('aria-labelledby="social-title"').length - 1, 1, "once");
  assert.deepEqual(SOURCES_SOCIAL.map((link) => [link.label, link.href]), EXPECTED);
  for (const link of SOURCES_SOCIAL) assert.equal(link.icon, SOCIAL_MARKS[link.id], `${link.label}: the same mark as the footer`);
  const section = sourcesSocialHtml();
  const rows = [...section.matchAll(/<a class="src-row src-row--social" href="([^"]+)" target="_blank" rel="noopener noreferrer">/g)];
  assert.equal(rows.length, 8, "eight destinations");
  assert.equal((section.match(/\(opens in a new tab\)/g) ?? []).length, 8);
  for (const link of SOURCES_SOCIAL) assert.ok(decodeURIComponent(link.href).toLowerCase().includes(link.handle.replace(/^[@u/]+/, "").toLowerCase()), `${link.label}: ${link.handle} comes from ${link.href}`);
  assert.doesNotMatch(section, /<script|<iframe|utm_|ping=/i, "no embeds or tracking");
  const { PUBLIC_PAGES } = await import("../frontend/src/public-pages.js");
  const copy = JSON.stringify(PUBLIC_PAGES["/sources"]);
  for (const platform of ["GitHub", "YouTube", "Instagram", "X", "Bluesky", "Reddit", "Threads", "Facebook"]) assert.ok(copy.includes(platform), `the page copy names ${platform}`);
});
