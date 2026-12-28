// Real HTTP checks of frontend/Caddyfile (2026-12-05): the homepage, marketing query strings, sign-in and two-factor callbacks, billing
// returns, password resets, deep links, query-preserving redirects, the www redirect, public documents, 404s and static files.
//
//   node scripts/caddy-routing-check.mjs --caddy=/path/to/caddy     run the given Caddy binary on frontend/dist, as production does
//   node scripts/caddy-routing-check.mjs --base=https://vibhavgpt.com   send the same requests to a running host (GET only)
//
// With --caddy, the Caddyfile is formatted and started the way Railpack starts it in production (`caddy fmt --overwrite`, then
// `caddy run --config <file> --adapter caddyfile`), from frontend/ so that `root * dist` is the built site; run `npm run build` in
// frontend/ first. Production's version is in the frontend service's build log (Caddy 2.11.9 on 2026-12-05); the binary's own
// version is printed so the two can be compared. Redirects are never followed: each check reads the status and Location itself.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { APP_QUERY_KEYS, isHomeRoot } from "../frontend/scripts/home-routes.js";

const arg = (name) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const caddy = arg("caddy");
let base = arg("base");
const frontend = path.resolve("frontend");
const dist = path.join(frontend, "dist");
if (!caddy && !base) throw new Error("Pass --caddy=<binary> or --base=<url>.");

// The two documents a / can be: the homepage (the hero page's own document) or the app shell. Read from the build, so a check compares
// the exact bytes served; against a live host they are told apart by the homepage's own marker instead.
const homeDoc = fs.existsSync(path.join(dist, "ice-preview/index.html")) ? fs.readFileSync(path.join(dist, "ice-preview/index.html"), "utf8") : null;
const shellDoc = fs.existsSync(path.join(dist, "index.html")) ? fs.readFileSync(path.join(dist, "index.html"), "utf8") : null;
// The homepage loads its own entry (/assets/ice-*.js), the app shell the app's (/assets/main-*.js).
const isHome = (body) => (caddy ? body === homeDoc : /src="\/assets\/ice-[\w-]+\.js"/.test(body) && !/src="\/assets\/main-[\w-]+\.js"/.test(body));
const isShell = (body) => (caddy ? body === shellDoc : /src="\/assets\/main-[\w-]+\.js"/.test(body) && !/src="\/assets\/ice-[\w-]+\.js"/.test(body));

// One GET, with headers sent exactly as given (fetch() drops a custom Host header) and no compression, so bodies compare byte for byte.
// Redirects are not followed.
const get = (address, headers = {}) => new Promise((resolve, reject) => {
  const url = new URL(address, base);
  const request = (url.protocol === "https:" ? https : http).get(url, { headers: { "Accept-Encoding": "identity", ...headers } }, (response) => {
    const chunks = [];
    response.on("data", (chunk) => chunks.push(chunk));
    response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
  });
  request.on("error", reject);
  request.setTimeout(20000, () => request.destroy(new Error(`timed out: ${address}`)));
});

let child;
const freePort = () => new Promise((resolve) => { const server = net.createServer(); server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
if (caddy) {
  if (!fs.existsSync(path.join(dist, "index.html"))) throw new Error("frontend/dist is not built: run `npm run build` in frontend/ first.");
  console.log(execFileSync(caddy, ["version"], { encoding: "utf8" }).trim());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "caddy-routing-"));
  const config = path.join(dir, "Caddyfile");
  fs.copyFileSync(path.join(frontend, "Caddyfile"), config);
  execFileSync(caddy, ["fmt", "--overwrite", config]);
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir, HOME: dir };
  execFileSync(caddy, ["validate", "--config", config, "--adapter", "caddyfile"], { cwd: frontend, env, stdio: "pipe" });
  console.log("caddy validate: ok");
  child = spawn(caddy, ["run", "--config", config, "--adapter", "caddyfile"], { cwd: frontend, env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  base = `http://127.0.0.1:${port}`;
  for (let tries = 0; ; tries += 1) {
    try { await get("/health"); break; } catch { if (tries > 100 || child.exitCode !== null) throw new Error(`Caddy did not start:\n${stderr}`); await new Promise((r) => setTimeout(r, 100)); }
  }
}

const results = [];
async function check(name, address, expect, { host } = {}) {
  const response = await get(address, host ? { Host: host } : {});
  const type = response.headers["content-type"] ?? null;
  const got = { status: response.status, location: response.headers.location ?? null, cache: response.headers["cache-control"] ?? null, type, body: response.status === 200 && /text\/html/.test(type ?? "") ? response.body : "" };
  const problems = expect(got);
  results.push({ name, address, ok: !problems, problems });
  console.log(`${problems ? "FAIL" : "ok  "}  ${name.padEnd(22)} ${host ? `[${host}] ` : ""}${address}${problems ? `  -> ${problems}` : ""}`);
}
const homepage = (g) => (g.status !== 200 ? `status ${g.status}` : !isHome(g.body) ? "not the homepage document" : g.cache !== "no-cache" ? `Cache-Control ${g.cache}` : null);
const appShell = (g) => (g.status !== 200 ? `status ${g.status}` : !isShell(g.body) ? "not the app shell" : g.cache !== "no-cache" ? `Cache-Control ${g.cache}` : null);
const redirect = (status, location) => (g) => (g.status !== status || g.location !== location ? `${g.status} ${g.location ?? ""} (wanted ${status} ${location})` : null);
const ok200 = (type) => (g) => (g.status !== 200 ? `status ${g.status}` : type && !(g.type ?? "").startsWith(type) ? `type ${g.type}` : null);
const notFound = (g) => (g.status !== 404 ? `status ${g.status}` : null);

// The homepage and ordinary marketing query strings.
for (const address of ["/", "/?utm_source=newsletter&utm_medium=email&utm_campaign=launch", "/?ref=friend", "/?gclid=abc123", "/?fbclid=x", "/?msclkid=1&utm_term=study"]) {
  if (!isHomeRoot("/", address.slice(1))) throw new Error(`home-routes.js disagrees: ${address}`);
  await check("marketing", address, homepage);
}
// Every query key the app reads on / reaches the app shell, alone, empty and mixed with marketing tags.
const groups = { auth: ["code", "state", "error", "error_description", "twoFactor", "twoFactorRequired", "twoFactorMethods", "mode", "token"], billing: ["billing", "upgraded", "credits"], "password reset": ["reset-password"], "deep link": ["conversation", "delete-account", "page", "tab", "toolkit", "connector"] };
const grouped = Object.values(groups).flat();
if (grouped.length !== APP_QUERY_KEYS.length || !APP_QUERY_KEYS.every((key) => grouped.includes(key))) throw new Error("Every APP_QUERY_KEYS entry is checked exactly once.");
for (const [group, keys] of Object.entries(groups)) for (const key of keys) {
  for (const address of [`/?${key}=1`, `/?${key}=`, `/?utm_source=x&${key}=abc`]) {
    if (isHomeRoot("/", address.slice(1))) throw new Error(`home-routes.js disagrees: ${address}`);
    await check(group, address, appShell);
  }
}
await check("auth", "/?code=4%2F0Ab&state=A1b2C3&scope=email", appShell);
await check("billing", "/?billing=success&session_id=cs_test_123", appShell);
await check("password reset", "/?reset-password=tok_abc&email=a%40example.com", appShell);
// App routes and deep links.
for (const address of ["/signup", "/login", "/app", "/app/chat?conversation=abc", "/app/settings/account?delete-account=1", "/app/study", "/onboarding", "/account", "/mobile-auth/turnstile"]) await check("app route", address, appShell);
// Canonical redirects keep the query string; the bare forms stay bare.
await check("redirect", "/terms-of-service", redirect(308, "/terms"));
await check("redirect", "/terms-of-service?utm_source=x&ref=y", redirect(308, "/terms?utm_source=x&ref=y"));
await check("redirect", "/privacy-policy", redirect(308, "/privacy"));
await check("redirect", "/privacy-policy?utm_source=x", redirect(308, "/privacy?utm_source=x"));
await check("redirect", "/settings", redirect(308, "/app/settings"));
await check("redirect", "/settings/account?delete-account=1", redirect(308, "/app/settings/account?delete-account=1"));
// The trailing slash is outside the captured section, so it is dropped (as production does).
await check("redirect", "/settings/billing/", redirect(308, "/app/settings/billing"));
await check("redirect", "/home", redirect(301, "/"));
await check("redirect", "/home?utm_source=x", redirect(301, "/?utm_source=x"));
await check("redirect", "/ice-preview/?upgraded=true", redirect(301, "/?upgraded=true"));
await check("redirect", "/pricing?utm_source=x", ok200("text/html"), { host: "vibhavgpt.com" });
if (caddy) {
  await check("www", "/pricing?utm_source=x", redirect(301, "https://vibhavgpt.com/pricing?utm_source=x"), { host: "www.vibhavgpt.com" });
  await check("www", "/?reset-password=tok", redirect(301, "https://vibhavgpt.com/?reset-password=tok"), { host: "www.vibhavgpt.com" });
}
// Public documents, static files, health and real 404s.
for (const address of ["/pricing", "/terms", "/privacy", "/guarantee", "/account-deletion"]) await check("public page", address, ok200("text/html"));
await check("static", "/brand/vibhavgpt-icon-64.png", ok200("image/png"));
await check("static", "/robots.txt", ok200());
await check("health", "/health", (g) => (g.status !== 200 ? `status ${g.status}` : null));
for (const address of ["/definitely-not-a-route", "/connect/other", "/home/nothing-here.html"]) await check("404", address, notFound);

child?.kill();
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
