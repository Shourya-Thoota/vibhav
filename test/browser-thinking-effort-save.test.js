// Choosing a thinking level saves cleanly on every reasoning model (2026-11-21), in a real browser against the built app. Choosing Medium
// on Vulcan showed "Choose a valid thinking effort.": the preferences route refused "medium". Here the page's PATCH
// /api/profile/preferences reaches the REAL profile router, over an in-memory database seeded with an older stored level ("xhigh"); the
// rest of the API is the shared design fixture. For Vulcan and Zenith, choosing Medium, Low and High each saves (200), shows no error,
// and stores the level; for a marketplace model, Medium is chosen and sent without an error. Needs `npm run build` in frontend/ first.
import test, { mock, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";
const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } } });
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })), loadOptionalSession: (_req, _res, next) => next() },
});

const { chromium } = await import("@playwright/test");
const { serve, systemBrowser, CONVERSATION_ID } = await import("../scripts/design-capture.mjs");
const { HOUSE_MODELS, THIRD_PARTY_MODELS, providerName } = await import("../frontend/src/model-marketplace.js");
const { profileRouter } = await import("../src/profile/router.js");

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const USER = "usr_design_sample";
const CHAT = `/app/chat?conversation=${CONVERSATION_ID}`;
const lineup = (plan) => ({ models: [], groups: [], userPlan: plan, lineup: { house: HOUSE_MODELS.map((m) => ({ id: m.id, name: m.name, house: true })), providers: ["glm", "gpt-6", "gemini-4"].map((p) => ({ id: p, name: providerName(p), models: THIRD_PARTY_MODELS.filter((m) => m.provider === p).map((m) => ({ id: m.id, name: m.name })) })) } });

let browser; let server; let base; const patches = [];
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  const { default: express } = await import("express");
  const real = express();
  real.use(express.json());
  real.use((req, _res, next) => { req.authSession = { user: { id: USER, email: "avery@example.com", name: "Avery Sample" } }; next(); });
  real.use((req, res, next) => { if (req.method === "PATCH") res.on("finish", () => patches.push({ status: res.statusCode, body: req.body })); next(); });
  real.use("/api/profile", profileRouter);
  const fixture = serve({ signedIn: true, emptyLibrary: false, images: false, onboarding: false });
  const delegate = fixture.listeners("request")[0];
  server = http.createServer((req, res) => (req.url.startsWith("/api/profile/preferences") ? real(req, res) : delegate(req, res)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); await client.close(); });

async function open(model, plan) {
  // An older stored level, as an account saved before the three levels may hold.
  await client.query("INSERT INTO user_profiles (user_id, thinking_effort) VALUES ($1, 'xhigh') ON CONFLICT (user_id) DO UPDATE SET thinking_effort = 'xhigh'", [USER]);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const sent = [];
  await page.route("**/api/models/catalog", (route) => route.fulfill({ json: lineup(plan) }));
  await page.route("**/api/billing/subscription", (route) => route.fulfill({ json: { subscription: { tier: plan, status: "active", billingSource: "stripe", currentPeriodEndsAt: "2026-12-15T00:00:00.000Z", cancelAtPeriodEnd: false }, maxAvailable: true } }));
  await page.route("**/api/usage", async (route) => { const response = await route.fetch(); route.fulfill({ response, json: { ...(await response.json()), tier: plan } }); });
  await page.route(`**/api/chat/conversations/${CONVERSATION_ID}*`, async (route) => {
    if (route.request().method() === "PATCH") return route.fulfill({ json: { conversation: { id: CONVERSATION_ID } } });
    const response = await route.fetch();
    const body = await response.json();
    return route.fulfill({ json: { ...body, conversation: { ...body.conversation, model } } });
  });
  await page.route("**/api/chat/stream", async (route) => {
    const payload = JSON.parse(route.request().postData() || "{}");
    sent.push(payload);
    const events = [["complete", { reply: "Done.", modelKey: payload.model, messageId: "m-reply", userMessageId: "m-user", conversationId: CONVERSATION_ID, sources: [], activitySummary: [] }]]
      .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: events });
  });
  await page.goto(`${base}${CHAT}`, { waitUntil: "networkidle" });
  await page.locator(".composer__level").first().waitFor({ timeout: 20000 });
  return { context, page, sent };
}
async function choose(page, label) {
  await page.locator(".composer__level").first().locator("button").first().click();
  const list = page.getByRole("listbox", { name: "Thinking level for your next response" });
  await list.locator("[role=option]").first().waitFor();
  await list.locator("[role=option]", { has: page.locator(".ui-option__label", { hasText: new RegExp(`^${label}$`) }) }).first().click();
}
const ERROR = /Choose a valid thinking effort|couldn't update your thinking effort/i;

for (const [model, plan] of [["vesper", "pro"], ["zenith", "max"]]) {
  test(`${model}: Medium, Low and High each save cleanly through the real preferences route, with no error shown`, { skip }, async () => {
    const { context, page } = await open(model, plan);
    try {
      assert.match(await page.locator(".composer__level").first().innerText(), /High/, "an older stored xhigh reads as High");
      for (const [label, stored] of [["Medium", "medium"], ["Low", "low"], ["High", "high"]]) {
        const before = patches.length;
        await choose(page, label);
        for (let i = 0; i < 50 && patches.length === before; i += 1) await page.waitForTimeout(100);
        const patch = patches.at(-1);
        assert.ok(patches.length > before, `${label}: saved through the real route`);
        assert.equal(patch.status, 200, `${label}: 200 from the real route`);
        await page.waitForTimeout(300);
        assert.doesNotMatch(await page.locator("body").innerText(), ERROR, `${label}: no error banner`);
        assert.match(await page.locator(".composer__level").first().innerText(), new RegExp(label), `${label}: the control shows it`);
        const { rows } = await client.query("SELECT thinking_effort FROM user_profiles WHERE user_id = $1", [USER]);
        assert.equal(rows[0].thinking_effort, stored, `${label}: stored as ${stored}`);
      }
    } finally { await context.close(); }
  });
}

test("a marketplace model (GPT-6.2 Sol): Medium is chosen and sent, with no error", { skip }, async () => {
  const { context, page, sent } = await open("gpt-6.2-sol", "max");
  try {
    await choose(page, "Medium");
    await page.locator(".composer__input").first().fill("Think about this.");
    await page.locator('button[aria-label="Send message"]').first().click();
    for (let i = 0; i < 50 && !sent.length; i += 1) await page.waitForTimeout(100);
    assert.equal(sent[0]?.thinkingLevel, "medium");
    await page.waitForTimeout(300);
    assert.doesNotMatch(await page.locator("body").innerText(), ERROR);
  } finally { await context.close(); }
});
