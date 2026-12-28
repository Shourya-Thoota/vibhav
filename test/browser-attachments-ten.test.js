// Ten attachments in a real browser against the built app and the shared fixture (Batch 3B, #34): eleven files chosen at once (images and
// documents mixed) add ten and name the eleventh; each uploads on its own request; one that fails says so and retries; removing one deletes
// its stored copy; Send waits for nothing and carries exactly the uploaded ids. Desktop and phone. Needs `npm run build` in frontend/ first.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { serve, systemBrowser } from "../scripts/design-capture.mjs";

const executablePath = systemBrowser();
const built = fs.existsSync(new URL("../frontend/dist/index.html", import.meta.url));
const skip = !executablePath ? "no system browser" : !built ? "frontend not built" : false;
let browser;
let server;
let base;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ headless: true, executablePath });
  server = serve({ signedIn: true, emptyLibrary: false, images: false, onboarding: false });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await browser?.close(); server?.close(); });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8AAAgMBAp0U3XkAAAAASUVORK5CYII=", "base64");

for (const width of [1280, 390]) {
  test(`${width}px: eleven chosen, ten added and the eleventh named; a failed upload retries; removing deletes; Send carries the ids`, { skip }, async () => {
    const context = await browser.newContext({ viewport: { width, height: 860 }, isMobile: width < 500, hasTouch: width < 500 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error.message)));
    let uploads = 0;
    let failedOnce = false;
    const deleted = [];
    let sentIds = null;
    await page.route("**/api/uploads", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const body = route.request().postDataBuffer()?.toString("latin1") ?? "";
      const name = /filename="([^"]+)"/.exec(body)?.[1] ?? "file";
      const files = (body.match(/filename="/g) ?? []).length;
      assert.equal(files, 1, "one file per upload request");
      if (name === "broken.txt" && !failedOnce) {
        failedOnce = true;
        return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "The upload was interrupted. Try again." }) });
      }
      uploads += 1;
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ attachments: [{ id: `up-${name}`, name, mimeType: "text/plain", kind: name.endsWith(".png") ? "image" : "document", sizeBytes: 10, status: "ready" }] }) });
    });
    await page.route("**/api/uploads/*", (route) => {
      if (route.request().method() === "DELETE") { deleted.push(decodeURIComponent(route.request().url().split("/").pop())); return route.fulfill({ status: 204, body: "" }); }
      return route.continue();
    });
    await page.route("**/api/chat/stream**", (route) => {
      sentIds = JSON.parse(route.request().postData() ?? "{}").attachmentIds ?? null;
      return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Fixture: not answering." }) });
    });
    await page.goto(`${base}/app/chat`, { waitUntil: "networkidle" });
    const files = [
      ...Array.from({ length: 5 }, (_, i) => ({ name: `photo-${i}.png`, mimeType: "image/png", buffer: PNG })),
      { name: "broken.txt", mimeType: "text/plain", buffer: Buffer.from("notes") },
      ...Array.from({ length: 5 }, (_, i) => ({ name: `notes-${i}.txt`, mimeType: "text/plain", buffer: Buffer.from(`notes ${i}`) })),
    ];
    await page.locator('input[type="file"][accept^=".pdf"]').setInputFiles(files);
    const tray = page.getByRole("group", { name: /Files attached to your next message/ });
    await tray.waitFor();
    assert.equal(await tray.locator(".tray__item").count(), 10, "ten added");
    await page.getByText("notes-4.txt wasn't added: a message can carry up to 10 files.").waitFor({ timeout: 5000 });
    // The failed one says so and has its own Retry.
    const broken = tray.locator('.tray__item[data-status="error"]');
    await broken.waitFor({ timeout: 10000 });
    assert.match(await broken.getAttribute("title"), /broken\.txt: The upload was interrupted/);
    await page.waitForFunction(() => document.querySelectorAll('.tray__item[data-status="uploading"]').length === 0, null, { timeout: 10000 });
    const box = page.locator("textarea").first();
    await box.fill("Compare these");
    // Model rules still apply: the default model reads text only, so images hold the message back.
    await box.press("Enter");
    await page.getByText("Choose a model that supports images to ask about an image.").waitFor({ timeout: 5000 });
    assert.equal(sentIds, null, "nothing was sent with images to a text-only model");
    // Removing a file deletes its stored copy.
    for (let i = 0; i < 5; i += 1) await tray.getByRole("button", { name: `Remove photo-${i}.png` }).click();
    assert.equal(await tray.locator(".tray__item").count(), 5);
    assert.deepEqual(deleted.sort(), ["up-photo-0.png", "up-photo-1.png", "up-photo-2.png", "up-photo-3.png", "up-photo-4.png"]);
    // A failed file holds the message back until it is retried or removed.
    await box.press("Enter");
    await page.getByText("A file didn't upload. Retry it or remove it, then send.").waitFor({ timeout: 5000 });
    assert.equal(sentIds, null, "nothing was sent past a failed file");
    await tray.getByRole("button", { name: "Retry uploading broken.txt" }).click();
    await page.waitForFunction(() => document.querySelectorAll('.tray__item[data-status="ready"]').length === 5, null, { timeout: 10000 });
    assert.match(await tray.locator("small").innerText(), /^5 of 10 uploaded/, "says the files are already uploaded");
    await box.press("Enter");
    for (let i = 0; i < 50 && !sentIds; i += 1) await page.waitForTimeout(100);
    assert.deepEqual([...(sentIds ?? [])].sort(), ["up-broken.txt", "up-notes-0.txt", "up-notes-1.txt", "up-notes-2.txt", "up-notes-3.txt"], "the message carries exactly the uploaded ids");
    assert.equal(uploads, 10, "ten successful uploads (the retried one once), each on its own request");
    assert.deepEqual(errors, []);
    await context.close();
  });
}
