import test from "node:test";
import assert from "node:assert/strict";
import { assertPublicHttps, downloadUrlFromPayload } from "../src/connectors/safe-download.js";

test("a connector download URL is taken only from a download field", () => {
  assert.equal(downloadUrlFromPayload({ webViewLink: "https://drive.google.com/file/d/abc/view", name: "Bio unit 2 quiz 2.pdf" }), null);
  assert.equal(downloadUrlFromPayload({ data: { s3url: "https://files.example.com/quiz.pdf" } }), "https://files.example.com/quiz.pdf");
});

test("download links must be public HTTPS", async () => {
  await assert.rejects(() => assertPublicHttps("http://files.example.com/a.pdf"), (error) => error.code === "unsafe_download");
  await assert.rejects(() => assertPublicHttps("https://127.0.0.1/a.pdf"), (error) => error.code === "unsafe_download");
  await assert.rejects(() => assertPublicHttps("https://169.254.169.254/latest"), (error) => error.code === "unsafe_download");
  await assert.rejects(() => assertPublicHttps("https://metadata.google.internal/"), (error) => error.code === "unsafe_download");
});
