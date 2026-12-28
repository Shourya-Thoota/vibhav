// Settings as a floating panel (2026-11-20), in a real browser against the built app and the shared design fixture (a fictitious account).
// At 1280x800 and 375x667, in both themes: the panel is a labelled dialog (centred with a left rail on a desktop, the whole screen with a
// tab strip on a phone), sections switch through the rail, Billing leads with the plan summary and its prices fit their cards, the content
// scrolls inside its own pane without moving the page behind, and Escape or the close button leaves. The billing portal is the same call
// as before, and the public Pricing page is unchanged. Needs `npm run build` in frontend/ first.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
const SUBSCRIPTION = { subscription: { tier: "plus", status: "active", billingSource: "stripe", currentPeriodEndsAt: "2026-12-15T00:00:00.000Z", cancelAtPeriodEnd: false }, maxAvailable: true };

let browser; let server; let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  server = serve({ signedIn: true, emptyLibrary: true, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

async function open(route, { width, height, theme }) {
  const touch = width < 760;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
  await context.addInitScript((sky) => { localStorage.setItem("vibhavgpt-theme", sky); localStorage.setItem("vibhavgpt-theme-chosen", "1"); }, theme);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  const portalCalls = [];
  await page.route("**/api/billing/subscription", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SUBSCRIPTION) }));
  await page.route("**/api/billing/portal", (route) => { portalCalls.push(route.request().method()); return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: `${base}/portal-landing` }) }); });
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  await page.locator(".settings__layout").waitFor({ timeout: 20000 });
  return { context, page, problems, portalCalls };
}

for (const theme of ["light", "dark"]) for (const [width, height] of [[1280, 800], [375, 667]]) {
  const phone = width < 760;
  test(`${width}x${height}, ${theme}: a labelled panel, ${phone ? "full-screen with a tab strip" : "centred with a left rail"}; sections switch; Billing leads with the plan; nothing overflows`, { skip }, async () => {
    const { context, page, problems } = await open("/app/settings/general", { width, height, theme });
    try {
      const dialog = page.getByRole("dialog", { name: "Settings" });
      assert.ok(await dialog.isVisible(), "the panel is a dialog named Settings");
      const shell = await page.evaluate(() => {
        const panel = document.querySelector(".settings__layout"); const r = panel.getBoundingClientRect(); const s = getComputedStyle(panel);
        const rail = document.querySelector(".settings__top").getBoundingClientRect();
        const close = [...document.querySelectorAll(".settings-back-btn")].find((b) => b.getBoundingClientRect().width > 0);
        const c = close.getBoundingClientRect();
        return { left: r.left, right: innerWidth - r.right, top: r.top, bottom: innerHeight - r.bottom, radius: parseFloat(s.borderTopLeftRadius), railWidth: rail.width, close: { w: c.width, h: c.height, label: close.getAttribute("aria-label"), left: c.left - r.left, top: c.top - r.top }, overflowX: document.documentElement.scrollWidth - innerWidth };
      });
      assert.equal(shell.close.label, "Close settings");
      assert.ok(shell.close.left < 24 && shell.close.top < 24, `the close button is at the top left (${shell.close.left}, ${shell.close.top})`);
      assert.equal(shell.overflowX, 0, "no sideways scroll");
      if (phone) {
        assert.ok(Math.abs(shell.left) < 1 && Math.abs(shell.right) < 1 && Math.abs(shell.top) < 1, "the panel is the whole screen");
        assert.ok(shell.close.w >= 44 && shell.close.h >= 44, `close is finger-sized (${shell.close.w}x${shell.close.h})`);
        const tabs = await page.locator(".settings-dock__item").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
        for (const h of tabs) assert.ok(h >= 44, `tab ${h}px tall`);
        assert.equal(await page.locator(".settings-search__input").evaluate((el) => getComputedStyle(el).fontSize), "16px", "16px input: no zoom on focus");
        assert.equal(await page.locator(".settings-mobile-picker").count(), 0, "one navigation on a phone: the tab strip");
      } else {
        assert.ok(shell.left > 40 && shell.right > 40 && Math.abs(shell.left - shell.right) <= 1, `centred (${shell.left} | ${shell.right})`);
        assert.ok(shell.radius >= 20 && shell.radius <= 24, `rounded corners (${shell.radius}px)`);
        assert.ok(shell.railWidth >= 200 && shell.railWidth <= 220, `left rail ${shell.railWidth}px`);
        const pill = await page.locator('.settings-dock__item[aria-current="page"]').evaluate((el) => ({ radius: parseFloat(getComputedStyle(el).borderTopLeftRadius), bg: getComputedStyle(el).backgroundColor, h: el.getBoundingClientRect().height }));
        assert.ok(pill.radius >= pill.h / 2 - 1, "the current section is a pill");
        assert.notEqual(pill.bg, "rgba(0, 0, 0, 0)", "with a soft highlight");
      }
      assert.equal(await page.locator(".settings-section__head h2").textContent(), "General");
      await page.locator(".settings-dock__item", { hasText: "Billing" }).click();
      await page.waitForURL(/\/app\/settings\/billing$/);
      await page.locator(".subscription--summary").waitFor();
      assert.equal(await page.locator(".settings-section__head h2").textContent(), "Billing");
      const summary = await page.evaluate(() => {
        const card = document.querySelector(".subscription--summary");
        const plans = document.querySelector(".plans");
        return {
          before: Boolean(card.compareDocumentPosition(plans) & Node.DOCUMENT_POSITION_FOLLOWING),
          title: card.querySelector(".subscription__title strong").textContent, badge: card.querySelector(".plan-badge").textContent,
          renewal: card.querySelector(".subscription__main > span")?.textContent ?? "",
          meter: card.querySelector('[role="meter"]')?.getAttribute("aria-valuetext"),
          portal: [...card.querySelectorAll("button")].map((b) => b.textContent.trim()),
          prices: [...document.querySelectorAll(".rate-card .plan__price")].map((p) => { const card2 = p.closest(".plan").getBoundingClientRect(); const box = p.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(p.firstChild); const text = range.getBoundingClientRect(); return { text: p.firstChild.textContent, overflow: p.scrollWidth - p.clientWidth, inside: text.left >= card2.left - 0.5 && text.right <= card2.right + 0.5 && box.right <= card2.right + 0.5 }; }),
        };
      });
      assert.ok(summary.before, "the plan summary comes before the plans");
      assert.equal(summary.title, "Plus plan");
      assert.equal(summary.badge, "Active");
      assert.match(summary.renewal, /renews/);
      assert.match(summary.meter ?? "", /^\d+ of \d+ images$/, "the image meter, from the usage counters");
      assert.deepEqual(summary.portal, ["Payment method & invoices", "Cancel plan"]);
      for (const price of summary.prices) assert.ok(price.overflow <= 0 && price.inside, `${price.text} fits its card`);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  });

  test(`${width}x${height}, ${theme}: the content scrolls inside its pane, and scrolling past its end never moves the page behind`, { skip }, async () => {
    const { context, page } = await open("/app/settings/billing", { width, height, theme });
    try {
      await page.locator(".subscription--summary").waitFor();
      const pane = await page.locator(".settings__sections").evaluate((el) => ({ overflowY: getComputedStyle(el).overflowY, overscroll: getComputedStyle(el).overscrollBehaviorY, scrollable: el.scrollHeight > el.clientHeight + 10 }));
      assert.equal(pane.overflowY, "auto");
      assert.equal(pane.overscroll, "contain");
      assert.ok(pane.scrollable, "Billing is longer than the pane");
      const box = await page.locator(".settings__sections").boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 300));
      for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(15); }
      await page.waitForTimeout(300);
      const after = await page.evaluate(() => { const el = document.querySelector(".settings__sections"); return { paneTop: el.scrollTop, paneEnd: el.scrollTop + el.clientHeight >= el.scrollHeight - 2, pageY: scrollY, docScroll: document.scrollingElement.scrollTop }; });
      assert.ok(after.paneTop > 0 && after.paneEnd, "the pane scrolled to its end");
      assert.equal(after.pageY, 0, "the page behind did not move");
      assert.equal(after.docScroll, 0);
      // Switching section starts the new one at its top.
      await page.locator(".settings-dock__item", { hasText: "General" }).click();
      await page.waitForURL(/\/app\/settings\/general$/);
      await page.waitForTimeout(150);
      assert.equal(await page.locator(".settings__sections").evaluate((el) => el.scrollTop), 0);
    } finally { await context.close(); }
  });
}

test("Escape and the close button leave Settings; the portal button makes the same call as before", { skip }, async () => {
  const { context, page, portalCalls } = await open("/app/settings/billing", { width: 1280, height: 800, theme: "light" });
  try {
    await page.locator(".subscription--summary").waitFor();
    await page.getByRole("button", { name: "Payment method & invoices" }).click();
    await page.waitForURL(/\/portal-landing$/, { timeout: 10000 });
    assert.deepEqual(portalCalls, ["POST"], "POST /api/billing/portal, then its URL");
  } finally { await context.close(); }
  const second = await open("/app/settings/general", { width: 1280, height: 800, theme: "light" });
  try {
    await second.page.locator(".settings-section__head h2").waitFor();
    await second.page.keyboard.press("Escape");
    await second.page.waitForFunction(() => !location.pathname.startsWith("/app/settings"), null, { timeout: 10000 });
  } finally { await second.context.close(); }
  const third = await open("/app/settings/general", { width: 375, height: 667, theme: "dark" });
  try {
    await third.page.getByRole("button", { name: "Close settings" }).first().click();
    await third.page.waitForFunction(() => !location.pathname.startsWith("/app/settings"), null, { timeout: 10000 });
  } finally { await third.context.close(); }
});

test("the public Pricing page is unchanged: no plan summary, no settings panel", { skip }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${base}/pricing`, { waitUntil: "networkidle" });
    await page.locator(".rate-card").waitFor();
    assert.equal(await page.locator(".subscription--summary, .settings__layout").count(), 0);
  } finally { await context.close(); }
});
