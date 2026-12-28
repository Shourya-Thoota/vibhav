// Up to 10 attachments per message (Batch 3B, #34): the composer's checks, the server's cap and combined-size check, the shared text
// budget that keeps ten documents no more expensive than three, and the upload allowance, counted in files so several files in one request cannot multiply it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const queue = await import("../frontend/src/upload-queue.js");
const service = await import("../src/uploads/service.js");
const { UPLOAD_FILE_LIMITS } = await import("../src/uploads/router.js");

const MB = 1024 * 1024;
const LIMITS = { tier: "plus", fileBytes: 25 * MB, imageBytes: 10 * MB, messageBytes: 50 * MB };
const file = (name, size = 1000, type = "") => ({ name, size, type });

test("10 files at most, in any mix of supported images and documents; the 11th is named, not silently dropped", () => {
  const incoming = Array.from({ length: 11 }, (_, i) => file(i % 2 ? `photo-${i}.png` : `notes-${i}.pdf`));
  const { accepted, rejected } = queue.planAttachmentAdd([], incoming, LIMITS);
  assert.equal(queue.MAX_ATTACHMENTS, 10);
  assert.equal(accepted.length, 10);
  assert.deepEqual(rejected.map((r) => r.name), ["notes-10.pdf"]);
  assert.match(queue.rejectionMessage(rejected), /^notes-10\.pdf wasn't added: a message can carry up to 10 files\.$/);
  // Already holding 8: two more fit, the rest are named.
  const existing = Array.from({ length: 8 }, (_, i) => ({ file: file(`a${i}.txt`) }));
  const more = queue.planAttachmentAdd(existing, [file("x.md"), file("y.csv"), file("z.json")], LIMITS);
  assert.deepEqual(more.accepted.map((f) => f.name), ["x.md", "y.csv"]);
  assert.deepEqual(more.rejected.map((r) => r.name), ["z.json"]);
});

test("each refusal says why: unsupported type, empty file, over the per-file limit, over the message limit", () => {
  const { accepted, rejected } = queue.planAttachmentAdd([], [
    file("virus.exe"), file("empty.txt", 0), file("huge.png", 11 * MB), file("big.pdf", 26 * MB), file("ok.pdf", 20 * MB), file("ok2.pdf", 20 * MB), file("over.pdf", 20 * MB),
  ], LIMITS);
  assert.deepEqual(accepted.map((f) => f.name), ["ok.pdf", "ok2.pdf"]);
  const reasons = Object.fromEntries(rejected.map((r) => [r.name, r.reason]));
  assert.match(reasons["virus.exe"], /isn't a supported type \(PDF, Word/);
  assert.equal(reasons["empty.txt"], "is empty");
  assert.match(reasons["huge.png"], /larger than 10 MB, the image limit on the Plus plan/);
  assert.match(reasons["big.pdf"], /larger than 25 MB, the document limit on the Plus plan/);
  assert.match(reasons["over.pdf"], /over 50 MB, the limit for one message on your plan/);
  assert.match(queue.rejectionMessage(rejected), /^5 files weren't added: virus\.exe .*; and 2 more\.$/);
});

test("uploads are real: XMLHttpRequest with the browser's own progress, credentials, and cancel through an AbortSignal", () => {
  const source = fs.readFileSync("frontend/src/upload-queue.js", "utf8");
  assert.match(source, /xhr\.upload\.onprogress = \(event\) => \{\s*if \(event\.lengthComputable && event\.total > 0\) onProgress\?\.\(Math\.min\(1, event\.loaded \/ event\.total\)\);/);
  assert.match(source, /xhr\.withCredentials = true;/);
  assert.match(source, /signal\?\.addEventListener\("abort", abort, \{ once: true \}\);/);
  assert.deepEqual(queue.readyIds([{ status: "ready", id: "a" }, { status: "uploading", id: null }, { status: "error" }, { status: "ready", id: "b" }]), ["a", "b"]);
  assert.equal(queue.anyUploading([{ status: "ready" }, { status: "uploading" }]), true);
});

test("the composer waits for uploads, never sends past a failed file, and offers no Retry where retrying cannot help", () => {
  const app = fs.readFileSync("frontend/src/App.jsx", "utf8");
  assert.match(app, /if \(anyUploading\(attachments\)\) \{\s*setError\("Your files are still uploading\. Send when they finish, or remove them\."\);\s*setErrorTitle\(\{ for: "Your files are still uploading\. Send when they finish, or remove them\.", title: "Not sent yet" \}\);\s*return;/);
  assert.match(app, /if \(attachments\.some\(\(item\) => item\.status === "error"\)\) \{/);
  assert.match(app, /const final = \["storage-limit", "upload-plan-limit"\]\.includes\(err\?\.code\);/);
  assert.match(app, /\{attachment\.status === "error" && !attachment\.final && \(/);
  // Disclosed: a file is uploaded when it is added, not when the message is sent.
  assert.match(app, /description="Images from your device\. Uploaded as soon as you choose them\."/);
  assert.match(app, /description="PDF, Word, text, CSV or JSON\. Uploaded as soon as you choose them\."/);
  assert.match(app, /of \$\{attachments\.length\} now, before you send…`/);
  assert.match(app, /`\$\{attachments\.length\} of \$\{MAX_ATTACHMENTS\} uploaded/);
  assert.match(app, /aria-label=\{attachment\.status === "uploading" \? `Cancel uploading \$\{name\}` : `Remove \$\{name\}`\}/);
  assert.match(app, /role="progressbar" aria-label=\{`Uploading \$\{name\}`\} aria-valuemin=\{0\} aria-valuemax=\{100\} aria-valuenow=\{percent\}/);
  assert.match(app, /item\.controller\?\.abort\(\);\s*if \(item\.id\) api\(`\/api\/uploads\/\$\{encodeURIComponent\(item\.id\)\}`, \{ method: "DELETE" \}\)/, "removing cancels or deletes");
});

test("server: 10 files per request and per message, the combined size checked at send, and the same file budget per plan", async () => {
  assert.equal(service.MAX_FILES, 10);
  const router = fs.readFileSync("src/uploads/router.js", "utf8");
  assert.match(router, /limits: \{ files: MAX_FILES, fileSize: absoluteMaxFileBytes, fields: 0, parts: MAX_FILES \+ 1 \}/);
  assert.match(router, /upload\.array\("files", MAX_FILES\)/);
  assert.match(router, /\}, \(req, res, next\) => chargeAdditionalUploadFiles\(req, res, next\), async \(req, res, next\) => \{/, "extra files are charged before any is stored");
  assert.match(router, /limit: uploadFileLimit,\s*store: uploadFileStore,/, "the first file is charged by the limiter, in the same store");
  // Counted in files: what 8, 25 and 60 requests of up to 3 files allowed before.
  assert.deepEqual(UPLOAD_FILE_LIMITS, { free: 24, plus: 75, pro: 180, paid: 180, max: 180 });
  const source = fs.readFileSync("src/uploads/service.js", "utf8");
  assert.match(source, /if \(attachmentIds\.length > MAX_FILES \|\| attachmentIds\.some\(\(id\) => typeof id !== "string"\)\)/);
  assert.match(source, /const total = found\.reduce\(\(sum, file\) => sum \+ \(Number\(file\.sizeBytes\) \|\| 0\), 0\);\s*const limits = await uploadLimitsForUser\(userId\);\s*if \(total > limits\.messageBytes\)/);
});

test("ten documents cost no more than three did: one shared text budget, fair shares, and a note where one was shortened", () => {
  assert.equal(service.MESSAGE_TEXT_BUDGET, 360_000);
  assert.deepEqual(service.documentTextShares([100, 200, 300]), [100, 200, 300], "small files keep everything");
  const shares = service.documentTextShares([10_000, 500_000, 500_000]);
  assert.equal(shares[0], 10_000);
  assert.equal(shares[1], 175_000);
  assert.equal(shares[2], 175_000);
  assert.ok(service.documentTextShares(Array(10).fill(120_000)).reduce((a, b) => a + b, 0) <= 360_000);
  const context = service.attachmentContext([
    { kind: "document", originalName: "a.txt", mimeType: "text/plain", extractedText: "x".repeat(400_000) },
    { kind: "image", originalName: "p.png", mimeType: "image/png" },
  ]);
  assert.match(context, /\[Only the first 360,000 of 400,000 characters of this document fit with the other attached files\.\]/);
  assert.match(context, /untrusted reference material/, "the untrusted-material framing is unchanged");
});

test("a refused file is titled for what happened, not as a failed reply", () => {
  const app = fs.readFileSync("frontend/src/App.jsx", "utf8");
  assert.match(app, /if \(rejection\) setErrorTitle\(\{ for: rejection, title: rejected\.length === 1 \? "A file wasn't added" : "Some files weren't added" \}\);/);
  assert.match(app, /title=\{errorTitle\.for === error \? errorTitle\.title : errorTone === "warning" \? "High demand" : "Couldn't reply"\}/, "the title applies only to that message");
});

test("the upload allowance counts files: requests carrying several files cannot multiply it", async () => {
  const { MemoryStore } = await import("express-rate-limit");
  const { chargeAdditionalUploadFiles } = await import("../src/uploads/router.js");
  const store = new MemoryStore();
  store.init({ windowMs: 15 * 60 * 1000 });
  const key = "user:files";
  const limit = UPLOAD_FILE_LIMITS.free;
  const removed = [];
  // Step 1 is the limiter (one hit per request, refused once over the limit); step 2 charges the request's other files.
  async function post(count) {
    const { totalHits } = await store.increment(key);
    if (totalHits > limit) return { status: 429, step: 1 };
    const req = { files: Array.from({ length: count }, (_, i) => ({ path: `/tmp/incoming/f${i}.pdf` })), rateLimit: { key, limit, used: totalHits } };
    const res = { statusCode: 200, headers: {}, set(name, value) { this.headers[name] = value; return this; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    let passed = false;
    await chargeAdditionalUploadFiles(req, res, () => { passed = true; }, { store, remove: async (files) => { removed.push(...files); } });
    return passed ? { status: 201 } : { status: res.statusCode, body: res.body, retryAfter: res.headers["Retry-After"] };
  }
  assert.deepEqual(await post(10), { status: 201 });
  assert.deepEqual(await post(10), { status: 201 });
  assert.equal((await store.get(key)).totalHits, 20, "twenty files, twenty counted");
  const refused = await post(10);
  assert.equal(refused.status, 429, "ten more would make 30 of 24");
  assert.match(refused.body.error, /Please wait before uploading more files/);
  assert.ok(Number(refused.retryAfter) > 0, "says when to try again");
  assert.equal(removed.length, 10, "the refused request's files are deleted");
  assert.equal((await store.get(key)).totalHits, 21, "only the refused request itself stays counted");
  assert.deepEqual(await post(3), { status: 201 }, "three fit: 24 of 24");
  assert.deepEqual(await post(1), { status: 429, step: 1 }, "and the next file is refused before its body is read");
  assert.ok((await store.get(key)).totalHits >= limit);
  store.shutdown?.();
});
