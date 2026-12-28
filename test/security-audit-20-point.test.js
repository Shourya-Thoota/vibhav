// Regression tests for the 20-point pre-deploy audit. Each test names the gap it guards.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { assertPublicHttps, blockedAddress, fetchSafeHttps, pinnedLookup } from "../src/connectors/safe-download.js";
import { accountGrantedToUser, assertComposioUploadUrl, testWildcardGrantsAllowed } from "../src/connectors/composio-adapter.js";
import { isZipArchive } from "../src/skills/importer.js";
import { WEB_SEARCH_RATE_LIMIT, webSearchLimiter } from "../src/search/router.js";
import { GENERATION_RATE_LIMIT } from "../src/generation/router.js";
import { requestPresentsSessionCredential, requireSession } from "../src/middleware/require-session.js";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const publicLookup = async () => [{ address: "1.1.1.1", family: 4 }];

test("connector downloads reject private, link-local, metadata, multicast, and embedded-private addresses", async () => {
  for (const target of [
    "http://files.example/a.pdf",
    "https://user:pass@files.example/a.pdf",
    "https://127.0.0.1/a.pdf",
    "https://10.1.2.3/a.pdf",
    "https://192.168.1.9/a.pdf",
    "https://172.16.0.4/a.pdf",
    "https://169.254.169.254/latest/meta-data",
    "https://224.0.0.1/",
    "https://[::1]/",
    "https://[fd00::1]/",
    "https://[fe80::1]/",
    "https://[64:ff9b::7f00:1]/",
    "https://[2002:7f00:1::]/",
    "https://2130706433/",
    "https://0177.0.0.1/",
    "https://localhost/a.pdf",
    "https://metadata.google.internal/",
  ]) {
    await assert.rejects(() => assertPublicHttps(target, publicLookup), (error) => error.code === "unsafe_download", target);
  }
  assert.equal(blockedAddress("1.1.1.1"), false);
  assert.equal(blockedAddress("2606:4700:4700::1111"), false);
  assert.equal((await assertPublicHttps("https://1.1.1.1/file.pdf")).hostname, "1.1.1.1");
});

test("a connector download follows only rechecked redirects and pins the addresses it already accepted", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ href: String(url), redirect: options.redirect, lookup: options.lookup });
    return new Response(null, { status: 302, headers: { location: "https://127.0.0.1/latest/meta-data" } });
  };
  await assert.rejects(
    () => fetchSafeHttps("https://files.example/a.pdf", fetchImpl, 0, publicLookup),
    (error) => error.code === "unsafe_download",
  );
  assert.equal(calls.length, 1, "the private redirect is not fetched");
  assert.equal(calls[0].redirect, "manual");
  const pinnedFromRequest = await new Promise((resolve, reject) => {
    calls[0].lookup("rebind.example", { all: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });
  assert.deepEqual(pinnedFromRequest, [{ address: "1.1.1.1", family: 4 }]);

  const lookup = pinnedLookup([{ address: "1.1.1.1", family: 4 }]);
  const pinned = await new Promise((resolve, reject) => {
    lookup("rebind.example", { all: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });
  assert.deepEqual(pinned, [{ address: "1.1.1.1", family: 4 }]);
});

test("a connector file hand-off refuses a private upload address unless that host is the local file service", async () => {
  const previous = process.env.COMPOSIO_FILES_URL;
  process.env.COMPOSIO_FILES_URL = "https://files.example";
  try {
    await assert.rejects(() => assertComposioUploadUrl("http://127.0.0.1/put/file"), (error) => error.code === "file_transfer_failed");
    await assert.rejects(() => assertComposioUploadUrl("https://169.254.169.254/latest"), (error) => error.code === "file_transfer_failed");
  } finally {
    if (previous === undefined) delete process.env.COMPOSIO_FILES_URL;
    else process.env.COMPOSIO_FILES_URL = previous;
  }
  process.env.COMPOSIO_FILES_URL = "http://127.0.0.1:9/files-api";
  try {
    assert.equal((await assertComposioUploadUrl("http://127.0.0.1:9/put/notes.pdf")).href, "http://127.0.0.1:9/put/notes.pdf");
    await assert.rejects(() => assertComposioUploadUrl("http://127.0.0.1:10/put/notes.pdf"), (error) => error.code === "file_transfer_failed");
  } finally {
    if (previous === undefined) delete process.env.COMPOSIO_FILES_URL;
    else process.env.COMPOSIO_FILES_URL = previous;
  }
});

test("production ignores the test-only wildcard connector grant", () => {
  const previousNode = process.env.NODE_ENV;
  const previousKey = process.env.COMPOSIO_API_KEY;
  process.env.NODE_ENV = "production";
  process.env.COMPOSIO_API_KEY = "ck_test_not_a_real_key";
  try {
    assert.equal(testWildcardGrantsAllowed(), false);
    assert.equal(accountGrantedToUser("user-a", "acct-foreign", null), false);
  } finally {
    if (previousNode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNode;
    if (previousKey === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = previousKey;
  }
});

test("web search and document generation are rate limited per account", async () => {
  assert.equal(WEB_SEARCH_RATE_LIMIT.limit, 30);
  assert.equal(GENERATION_RATE_LIMIT.limit, 30);
  assert.match(read("src/search/router.js"), /searchRouter\.post\("\/", requireSession, webSearchLimiter/);
  assert.match(read("src/generation/router.js"), /generationRouter\.use\(generationLimiter\)/);

  const app = express();
  app.use((req, _res, next) => {
    req.authSession = { user: { id: "rate-user" } };
    next();
  });
  app.post("/search", webSearchLimiter, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    for (let i = 0; i < WEB_SEARCH_RATE_LIMIT.limit; i += 1) {
      const response = await fetch(`${base}/search`, { method: "POST" });
      assert.equal(response.status, 200);
    }
    const blocked = await fetch(`${base}/search`, { method: "POST" });
    assert.equal(blocked.status, 429);
    const body = await blocked.json();
    assert.equal(body.code, "rate_limited");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("auth cookies keep their established names (existing sessions stay signed in), and source maps are not served", () => {
  const auth = read("src/auth.js");
  assert.match(auth, /trustedOrigins: config\.authTrustedOrigins/);
  // 2026-11-23 incident: the Secure-prefixed cookie rename (useSecureCookies) shipped with the better-auth 1.7.27 upgrade that broke
  // every auth route, and on its own it would sign every existing session out. It is not configured until a migration reads both names.
  assert.doesNotMatch(auth, /useSecureCookies/);
  assert.doesNotMatch(auth, /defaultCookieAttributes/);
  assert.match(read("src/server.js"), /origin: config\.clientOrigins/);
  assert.doesNotMatch(read("src/server.js"), /origin:\s*["']\*["']/);
  assert.match(read("frontend/vite.config.js"), /sourcemap:\s*false/);
  assert.match(read("frontend/Caddyfile"), /hide \*\.map/);
});

test("a skill package is accepted only when its bytes are a zip archive", () => {
  assert.equal(isZipArchive(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])), true);
  assert.equal(isZipArchive(Buffer.from("not a zip")), false);
  assert.equal(isZipArchive(Buffer.from("# Skill\nHello")), false);
});

test("a request with no session credential is anonymous before the auth database is asked", async () => {
  assert.equal(requestPresentsSessionCredential({ headers: {} }), false);
  assert.equal(requestPresentsSessionCredential({ headers: { cookie: "theme=ember" } }), false);
  assert.equal(requestPresentsSessionCredential({ headers: { cookie: "better-auth.session_token=present" } }), true);
  assert.equal(requestPresentsSessionCredential({ headers: { cookie: "__Secure-better-auth.session_token=present" } }), true);
  assert.equal(requestPresentsSessionCredential({ headers: { authorization: "Bearer session-token" } }), true);

  const app = express();
  app.get("/private", requireSession, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/private`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, "Sign in is required.");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
