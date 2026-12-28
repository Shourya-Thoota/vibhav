// The PayPal sandbox kit's webhook gateway (scripts/paypal-sandbox/webhook-gateway.mjs) is the only thing a public tunnel reaches. This
// starts it in front of a stand-in API and checks that only POST /api/webhooks/paypal with JSON and PayPal's headers is forwarded, byte
// for byte; every other request is answered by the gateway and never reaches the API.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import test from "node:test";

test("only POST /api/webhooks/paypal with a JSON body reaches the API, unchanged; everything else stops at the gateway", async (t) => {
  const seen = [];
  const api = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") }); res.writeHead(200).end("ok"); });
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  t.after(() => api.close());
  const port = 30000 + Math.floor(Math.random() * 20000);
  const gateway = spawn(process.execPath, ["scripts/paypal-sandbox/webhook-gateway.mjs"], {
    env: { ...process.env, GATEWAY_PORT: String(port), GATEWAY_API: `http://127.0.0.1:${api.address().port}` }, stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => gateway.kill());
  const logs = [];
  await new Promise((resolve, reject) => {
    gateway.stdout.on("data", (d) => { logs.push(String(d)); if (String(d).includes("Webhook gateway on")) resolve(); });
    gateway.on("exit", (code) => reject(new Error(`gateway exited ${code}`)));
  });
  const url = (path) => `http://127.0.0.1:${port}${path}`;
  const paypal = { "content-type": "application/json", "paypal-transmission-id": "abc-123", "paypal-transmission-sig": "sig", "paypal-transmission-time": "t", "paypal-cert-url": "https://api.sandbox.paypal.com/c", "paypal-auth-algo": "SHA256withRSA" };
  const raw = '{"id":"WH-1",  "event_type":"PAYMENT.CAPTURE.COMPLETED"}\n';

  const refused = [
    ["GET", "/api/health", 404], ["POST", "/api/auth/sign-in/email", 404], ["POST", "/api/billing/checkout", 404], ["GET", "/api/me", 404],
    ["POST", "/api/webhooks/stripe", 404], ["POST", "/api/webhooks/paypal?x=1", 404], ["POST", "/api/webhooks/paypal/../../api/me", 404],
    ["GET", "/api/webhooks/paypal", 405], ["PUT", "/api/webhooks/paypal", 405],
  ];
  for (const [method, path, status] of refused) {
    const response = await fetch(url(path), { method, ...(method === "GET" ? {} : { body: "{}", headers: { "content-type": "application/json" } }) });
    assert.equal(response.status, status, `${method} ${path}`);
  }
  assert.equal((await fetch(url("/api/webhooks/paypal"), { method: "POST", body: "x", headers: { "content-type": "text/plain" } })).status, 415);
  const big = await fetch(url("/api/webhooks/paypal"), { method: "POST", body: "x".repeat(300 * 1024), headers: { "content-type": "application/json" } }).catch(() => ({ status: 0 }));
  assert.ok([413, 0].includes(big.status), "an oversized body is cut off");
  assert.equal(seen.length, 0, "nothing reached the API");

  const ok = await fetch(url("/api/webhooks/paypal"), { method: "POST", body: raw, headers: { ...paypal, cookie: "session=secret", authorization: "Bearer x", "x-forwarded-for": "1.2.3.4" } });
  assert.equal(ok.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "/api/webhooks/paypal");
  assert.equal(seen[0].body, raw, "the body is forwarded byte for byte, so PayPal's signature still verifies");
  for (const name of Object.keys(paypal)) assert.equal(seen[0].headers[name], paypal[name], name);
  for (const name of ["cookie", "authorization", "x-forwarded-for"]) assert.equal(seen[0].headers[name], undefined, `${name} is not forwarded`);
  const output = logs.join("");
  assert.doesNotMatch(output, /secret|Bearer|WH-1/, "no body, cookie or credential in the gateway's log");
  assert.match(output, /forwarded->200 POST \/api\/webhooks\/paypal transmission=abc-123/);
});
