// The ice-preview page is the homepage at / (2026-11-22; its cave hero became the wave hero on 2026-12-05). These check the routing every server shares (frontend/scripts/home-routes.js),
// that production's Caddyfile says the same, that the routes behave over HTTP on the test fixture server, that the built page is a
// proper public homepage (metadata, readable HTML, no preview-only noindex), and that the loader no longer waits for nothing.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { APP_QUERY_KEYS, HOME_DOCUMENT, RETIRED_HOME_PATHS, hasAppQuery, homeRedirectTarget, isHomeRoot } from "../frontend/scripts/home-routes.js";
import { PUBLIC_PAGES, SITE_ORIGIN, publicPagePath } from "../frontend/src/public-pages.js";
import { TRADEMARK_NOTICE } from "../frontend/src/site-footer.js";
import { serve } from "../scripts/design-capture.mjs";

const read = (file) => fs.readFileSync(path.resolve(file), "utf8");
const dist = path.resolve("frontend/dist");
const built = fs.existsSync(path.join(dist, HOME_DOCUMENT)) && fs.existsSync(path.join(dist, "index.html"));

test("the shared routes: retired homepage addresses move to /, keeping the query string; their files do not", () => {
  assert.equal(HOME_DOCUMENT, "ice-preview/index.html");
  assert.deepEqual([...RETIRED_HOME_PATHS], ["/home", "/home/", "/home/index.html", "/ice-preview", "/ice-preview/", "/ice-preview/index.html"]);
  assert.equal(homeRedirectTarget("/home"), "/");
  assert.equal(homeRedirectTarget("/home/", "?upgraded=true"), "/?upgraded=true");
  assert.equal(homeRedirectTarget("/ice-preview/", "utm_source=x&b=2"), "/?utm_source=x&b=2");
  for (const file of ["/home/models/lumen.svg", "/home/artwork/story-study-light.webp", "/brand/vibhavgpt-icon-64.png", "/", "/login", "/app"]) {
    assert.equal(homeRedirectTarget(file), null, `${file} is not redirected`);
  }
  assert.equal(isHomeRoot("/"), true);
  assert.equal(isHomeRoot("/", "?upgraded=true"), false, "a / with a key the app reads is the app shell's (billing and sign-in returns)");
});

// 2026-12-05: any query string at all used to send / to the app shell, so a campaign link (?utm_source=…) opened the sign-in screen.
test("the shared routes: ordinary query parameters still get the homepage; the app's own keys get the app shell", () => {
  for (const query of ["", "?", "utm_source=newsletter&utm_medium=email&utm_campaign=launch", "?gclid=abc", "?fbclid=x", "?ref=producthunt",
    "?v=2", "?lang=en", "?signedIn", "?utm_source=x&utm_content=", "?Billing=return", "?errors=1", "?a=%zz"]) {
    assert.equal(isHomeRoot("/", query), true, `/${query.startsWith("?") || !query ? query : `?${query}`} is the homepage`);
  }
  // Every return the backend sends to /, and the app's deep links, keep the app shell, with or without tracking alongside.
  for (const query of ["?billing=return", "?reset-password=true", "?upgraded=true", "?credits=success", "?credits=cancelled", "?error=email_not_verified",
    "?error=access_denied&error_description=x", "?twoFactorRequired=true&twoFactor=required&twoFactorMethods=totp,otp", "?mode=signup",
    "?conversation=abc", "?delete-account", "?page=extensions&tab=connectors&toolkit=gmail", "?connector=slack", "?code=x&state=y", "?token=t",
    "?utm_source=x&billing=return", "?error="]) {
    assert.equal(isHomeRoot("/", query), false, `/${query} is the app shell`);
    assert.equal(hasAppQuery(query), true);
  }
  assert.equal(isHomeRoot("/login", ""), false, "only / is ever the homepage");
  assert.equal(isHomeRoot("/app", "?utm_source=x"), false);
  assert.equal(new Set(APP_QUERY_KEYS).size, APP_QUERY_KEYS.length, "no key is listed twice");
});

// The keys are not a guess: each one is something the backend sends to / or the app reads when it opens there.
test("the app's query keys cover what the backend sends to / and what the app reads at /", () => {
  const backend = read("src/billing/service.js") + read("src/email/service.js") + read("src/auth.js");
  assert.match(backend, /\$\{baseUrl\}\/\?billing=return/);
  assert.match(backend, /\$\{APP_URL\}\/\?reset-password=true/);
  for (const key of ["twoFactorRequired", "twoFactor", "twoFactorMethods"]) assert.match(backend, new RegExp(`searchParams\\.set\\("${key}"`));
  const app = read("frontend/src/App.jsx") + read("frontend/src/settings-routes.js") + read("frontend/src/components/extensions/Extensions.jsx");
  for (const key of ["upgraded", "credits", "billing", "reset-password", "error", "twoFactor", "twoFactorRequired", "twoFactorMethods", "mode", "conversation", "delete-account", "page", "toolkit", "connector"]) {
    assert.ok(app.includes(`"${key}"`), `the app reads ?${key}`);
    assert.ok(APP_QUERY_KEYS.includes(key), `?${key} keeps the app shell at /`);
  }
});

test("production's Caddyfile routes the homepage exactly as the shared list says", () => {
  const caddy = read("frontend/Caddyfile").replace(/^\s*#.*$/gm, "");
  for (const name of ["retiredHomeBare", "retiredHomeQuery"]) {
    const block = caddy.match(new RegExp(`@${name} \\{([\\s\\S]*?)\\n\\t\\}`))?.[1];
    assert.ok(block, `@${name} is defined`);
    assert.deepEqual(block.match(/path ([^\n]+)/)[1].trim().split(/\s+/), [...RETIRED_HOME_PATHS], `@${name}: the same addresses`);
  }
  assert.match(caddy, /redir @retiredHomeBare \/ 301/);
  assert.match(caddy, /redir @retiredHomeQuery \/\?\{query\} 301/);
  const homeRoot = caddy.match(/handle @homeRoot \{([\s\S]*?)\n\t\}/)[1];
  assert.match(homeRoot, new RegExp(`rewrite \\* /${HOME_DOCUMENT.replace(".", "\\.")}`), "a bare / serves the homepage");
  const homeMatcher = caddy.match(/@homeRoot \{([\s\S]*?)\n\t\}/)?.[1];
  assert.ok(homeMatcher, "@homeRoot is defined");
  assert.match(homeMatcher, /^\s*path \/\s*$/m, "only /");
  assert.doesNotMatch(homeMatcher, /expression/, "ordinary query strings no longer leave the homepage");
  assert.deepEqual([...homeMatcher.matchAll(/^\s*not query ([^\s=]+)=\*\s*$/gm)].map((m) => m[1]), [...APP_QUERY_KEYS], "@homeRoot excludes exactly the app's keys, in order, one `not` each");
  assert.equal(homeMatcher.trim().split("\n").length, 1 + APP_QUERY_KEYS.length, "and nothing else");
  // Sign-in callbacks, billing returns and the app keep the app shell.
  assert.match(caddy, /@appShell path \/ \/signup \/login \/app \/app\/\*/);
  assert.doesNotMatch(caddy, /rewrite \* \/home\/index\.html/, "the old homepage is no longer served at /");
});

test("production's Caddyfile: canonical redirects keep the query string, and www goes to the bare domain", () => {
  const caddy = read("frontend/Caddyfile").replace(/^\s*#.*$/gm, "");
  // Caddy's redir sends exactly its target, so every canonical redirect has a bare form and a form that carries {query}.
  for (const [name, from, to] of [["terms", "path /terms-of-service", "/terms"], ["privacy", "path /privacy-policy", "/privacy"],
    ["settingsShortcut", "path_regexp settingsShortcut ^/settings(/[a-z-]*)?/?$", "/app/settings{re.settingsShortcut.1}"]]) {
    const bare = caddy.match(new RegExp(`@${name}Bare \\{([\\s\\S]*?)\\n\\t\\}`))?.[1];
    const query = caddy.match(new RegExp(`@${name}Query \\{([\\s\\S]*?)\\n\\t\\}`))?.[1];
    assert.ok(bare && query, `@${name}Bare and @${name}Query are defined`);
    assert.ok(bare.includes(from) && query.includes(from), `both match ${from}`);
    assert.match(bare, /expression \{query\} == ""/);
    assert.match(query, /expression \{query\} != ""/);
    assert.ok(caddy.includes(`redir @${name}Bare ${to} 308`), `${name}: bare -> ${to}`);
    assert.ok(caddy.includes(`redir @${name}Query ${to}?{query} 308`), `${name}: keeps the query`);
  }
  // No redirect anywhere drops the query: every redir either targets an external URL, keeps {query} or {uri}, or only matches a
  // request with no query string.
  for (const [, matcher, target] of caddy.matchAll(/^\s*redir (\S+) (\S+)/gm)) {
    if (/^https:\/\/github\.com\//.test(target)) continue; // release downloads: the query means nothing there
    if (/\{query\}|\{uri\}/.test(target)) continue;
    const block = caddy.match(new RegExp(`${matcher.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([\\s\\S]*?)\\n\\t\\}`))?.[1] ?? "";
    assert.match(block, /expression \{query\} == ""/, `redir ${matcher} ${target} only applies when there is no query string to lose`);
  }
  assert.match(caddy, /@wwwHost host www\.vibhavgpt\.com\s*\n\s*redir @wwwHost https:\/\/vibhavgpt\.com\{uri\} 301/, "www -> the bare domain, same path and query");
  // Redirects run before routing, so www never serves a page of its own.
  assert.ok(caddy.indexOf("@wwwHost") < caddy.indexOf("handle @homeRoot"));
});

test("metadata: the homepage is / (canonical, sitemap, structured data), and /home or /ice-preview mean the same page", () => {
  assert.ok(PUBLIC_PAGES["/"], "the homepage's metadata is under /");
  assert.equal(PUBLIC_PAGES["/home"], undefined);
  assert.equal(publicPagePath("/home/"), "/");
  assert.equal(publicPagePath("/ice-preview/index.html"), "/");
  assert.equal(publicPagePath("/"), "/");
  assert.equal(SITE_ORIGIN, "https://vibhavgpt.com");
});

test("the entrance waits for nothing: no loader, no inert page, and only its own two faces are preloaded", () => {
  const app = read("frontend/ice-preview/src/App.tsx");
  const html = read("frontend/ice-preview/index.html");
  assert.doesNotMatch(app, /Preloader|inert|LOADER_TIMEOUT_MS/);
  assert.doesNotMatch(html, /assets\.uberdesigner\.ai/);
  const preloads = html.match(/<link\b[^>]*rel="preload"[^>]*>/g) ?? [];
  assert.deepEqual(preloads.map((tag) => tag.match(/href="([^"]+)"/)?.[1]), ["/fonts/v1/inter/inter-latin-wght-normal.woff2", "/fonts/v1/source-serif-4/source-serif-4-latin-opsz-normal.woff2"], "only the self-hosted text and headline faces are preloaded");
  assert.equal(fs.existsSync(path.resolve("frontend/ice-preview/src/config.ts")), false, "the cave's frame config is gone");
});

test("the source page carries no preview-only restriction", () => {
  const html = read("frontend/ice-preview/index.html");
  assert.doesNotMatch(html, /noindex|nofollow/i);
  assert.match(html, /<div id="root"><!-- home-static --><\/div>/);
});

test("built: / is a public homepage: metadata, one h1, the entrance's words, the footer, and no provider names", { skip: !built && "frontend/dist is not built" }, () => {
  const html = fs.readFileSync(path.join(dist, HOME_DOCUMENT), "utf8");
  const body = html.slice(html.indexOf("<body"));
  assert.ok(html.includes(`<title>${PUBLIC_PAGES["/"].title}</title>`));
  assert.ok(html.includes(`<link rel="canonical" href="${SITE_ORIGIN}/">`));
  assert.ok(html.includes(`<meta property="og:url" content="${SITE_ORIGIN}/">`));
  assert.doesNotMatch(html, /noindex|nofollow/i);
  assert.equal((body.match(/<h1(?:\s|>)/g) ?? []).length, 1);
  assert.match(body, /<h1 class="home-start__headline">Chat, study and create\.<\/h1>/);
  assert.match(body, /<span class="home-start__name">VibhavOS<\/span>/);
  assert.match(body, /<p class="home-start__line">Private AI that never trains on your data\.<\/p>/);
  assert.match(body, /<footer class="site-footer">[\s\S]*© 2026 Vibhav Thoota[\s\S]*<\/footer>/);
  for (const href of ["/login", "/signup", "/terms", "/privacy", "https://vibhavgpt.org", "https://vibhavthoota.dev"]) assert.ok(body.includes(`href="${href}"`), `links to ${href}`);
  // Under the first screen, the plans and the questions; the old showcase sections stay gone.
  assert.match(body, /<section class="home-plans" id="plans"[\s\S]*<section class="home-faq"[\s\S]*<footer class="site-footer">/);
  for (const gone of ["id=\"models\"", "id=\"study\"", "id=\"build\"", "orbits__", "osh-root", "hero-title", "Showcase", "Stories"]) assert.ok(!body.includes(gone), `no ${gone} on the homepage`);
  // Readable text for search engines and readers without script: the brand, one line on privacy, the actions and the footer.
  const text = body.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, "").replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean);
  assert.ok(text.length >= 15, `readable text for search engines and readers without script (${text.length} words)`);
  assert.ok(text.includes("Private") && text.includes("data."), "the privacy line is in the readable HTML");
  // The two "Add to Preferred Sources" links go to Google's page with each of our domains typed in; they name no model or provider.
  const preferred = /<p class="site-footer__preferred">[\s\S]*?<\/p>/g;
  assert.deepEqual([...(body.match(preferred) ?? []).join("").matchAll(/href="([^"]+)"/g)].map((match) => match[1]), ["https://www.google.com/preferences/source?q=vibhavgpt.com", "https://www.google.com/preferences/source?q=vibhavthoota.dev"]);
  // The footer's trademark notice, with Google's licence line for the Android robot: exactly this, naming no AI company or model.
  const legal = /<p class="site-footer__legal">[\s\S]*?<\/p>/g;
  assert.deepEqual(body.match(legal), [`<p class="site-footer__legal">${TRADEMARK_NOTICE}</p>`]);
  // No AI company or model is named anywhere on the homepage, so no house tier is tied to a provider.
  assert.doesNotMatch(body.replace(preferred, "").replace(legal, ""), /\b(openai|google|gemini|z\.ai|glm|gpt-\d|anthropic|claude|mistral|cohere|deepseek|qwen|llama|groq)\b/i);
  const sitemap = fs.readFileSync(path.join(dist, "sitemap.xml"), "utf8");
  assert.ok(sitemap.includes(`<loc>${SITE_ORIGIN}/</loc>`));
  assert.ok(!sitemap.includes(`<loc>${SITE_ORIGIN}/home</loc>`));
});

test("built, over HTTP on the test server: /, the retired addresses, and the app's routes", { skip: !built && "frontend/dist is not built" }, async () => {
  const server = serve({ signedIn: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p) => fetch(base + p, { redirect: "manual" });
  try {
    const home = await get("/");
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<h1 class="home-start__headline">Chat, study and create\.<\/h1>/);
    for (const [from, to] of [["/home", "/"], ["/home/", "/"], ["/home/index.html", "/"], ["/home/?upgraded=true", "/?upgraded=true"], ["/ice-preview", "/"], ["/ice-preview/", "/"], ["/ice-preview/?a=1", "/?a=1"]]) {
      const res = await get(from);
      assert.equal(res.status, 301, `${from} redirects permanently`);
      assert.equal(res.headers.get("location"), to, `${from} -> ${to}`);
    }
    const shell = fs.readFileSync(path.join(dist, "index.html"), "utf8");
    for (const p of ["/?utm_source=newsletter&utm_medium=email", "/?gclid=abc", "/?ref=hn"]) {
      const res = await get(p);
      assert.equal(res.status, 200, p);
      assert.match(await res.text(), /<h1 class="home-start__headline">Chat, study and create\.<\/h1>/, `${p} is the homepage`);
    }
    for (const p of ["/?upgraded=true", "/?billing=return", "/?reset-password=true", "/?error=access_denied", "/?twoFactorRequired=true&twoFactor=required&twoFactorMethods=totp",
      "/?utm_source=x&billing=return", "/login", "/signup", "/app", "/app/chat"]) {
      const res = await get(p);
      assert.equal(res.status, 200, p);
      assert.equal(await res.text(), shell, `${p} is the app shell`);
    }
    for (const [p, type] of [["/home/models/lumen.svg", "image/svg+xml"], ["/brand/vibhavgpt-icon-64.png", "image/png"]]) {
      const res = await get(p);
      assert.equal(res.status, 200, `${p} is still served`);
      assert.match(res.headers.get("content-type") ?? "", new RegExp(type.replace("+", "\\+")));
    }
  } finally { server.close(); }
});

test("CI runs the real Caddy routing check: production's version, checksums verified, every check required", () => {
  const workflow = fs.readFileSync(path.resolve(".github/workflows/postgres-concurrency-ci.yml"), "utf8");
  const start = workflow.indexOf("      - name: Install Caddy 2.11.9");
  assert.ok(start > workflow.indexOf("browser-tests:"), "in the browser job, which builds the frontend");
  const steps = workflow.slice(start);
  // Production's Caddy (the frontend service's build log, 2026-12-05), the official release, pinned and verified before it runs.
  assert.match(steps, /CADDY_VERSION: 2\.11\.9\n/);
  assert.match(steps, /CADDY_TARBALL_SHA256: [0-9a-f]{64}\n/);
  assert.match(steps, /CADDY_CHECKSUMS_SHA256: [0-9a-f]{64}\n/);
  assert.match(steps, /https:\/\/github\.com\/caddyserver\/caddy\/releases\/download\/v\$\{CADDY_VERSION\}/);
  assert.match(steps, /set -euo pipefail/);
  assert.match(steps, /\| sha256sum -c -\n[^\n]*\| sha256sum -c -\n[^\n]*\| sha512sum -c -\n/, "both SHA-256 pins and the release's SHA-512 are checked");
  assert.match(steps, /grep -q "\^v\$\{CADDY_VERSION\} "/, "the binary reports that version");
  assert.match(steps, /run: node scripts\/caddy-routing-check\.mjs --caddy="\$CADDY_BIN"\n/);
  assert.doesNotMatch(steps, /continue-on-error/, "a failed check fails the job");
  assert.equal((steps.match(/if: \$\{\{ !cancelled\(\) && matrix\.shard == 1 \}\}/g) ?? []).length, 2, "both steps run on one shard, even after a browser test failure");
  // The check fails on any failed request, and covers every key the app reads on /.
  const script = fs.readFileSync(path.resolve("scripts/caddy-routing-check.mjs"), "utf8");
  assert.match(script, /process\.exit\(failed\.length \? 1 : 0\)/);
  assert.match(script, /Every APP_QUERY_KEYS entry is checked exactly once/);
  assert.ok(APP_QUERY_KEYS.every((key) => script.includes(`"${key}"`)), "every app query key is listed in the check");
});
