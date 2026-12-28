import test from "node:test";
import assert from "node:assert/strict";
import { createPayPalClient } from "../src/billing/paypal-client.js";

const sandbox = {
  environment: "sandbox",
  clientId: "test-client",
  clientSecret: "test-secret",
  webhookId: "test-webhook",
};

test("PayPal shares a token request and uses the same request ID on a throttled retry", async () => {
  let tokens = 0;
  const sentIds = [];
  const waits = [];
  const client = createPayPalClient(sandbox, {
    sleep: async (ms) => { waits.push(ms); },
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).hostname, "api-m.sandbox.paypal.com");
      if (url.endsWith("/token")) {
        tokens += 1;
        assert.equal(init.body, "grant_type=client_credentials");
        return Response.json({ access_token: "test-token", expires_in: 3600 });
      }
      assert.equal(init.headers.Authorization, "Bearer test-token");
      if (init.method === "GET") return Response.json({});
      sentIds.push(init.headers["PayPal-Request-Id"]);
      return sentIds.length === 1 ? Response.json({}, { status: 429 }) : Response.json({ id: "created" });
    },
  });
  await Promise.all([
    client.request("/v1/resource"),
    client.request("/v1/resource", { method: "POST", requestId: "checkout-attempt", body: {} }),
  ]);
  assert.equal(tokens, 1);
  assert.deepEqual(sentIds, ["checkout-attempt", "checkout-attempt"]);
  assert.deepEqual(waits, [250]);
});

test("PayPal forwards the original event and accepts only a successful signature verdict", async () => {
  const raw = Buffer.from('{"id": "WH-1",  "event_type": "PAYMENT.TEST"}\n');
  const headers = Object.fromEntries([
    "paypal-auth-algo", "paypal-cert-url", "paypal-transmission-id", "paypal-transmission-sig", "paypal-transmission-time",
  ].map((name) => [name, `value-${name}`]));
  let status = "FAILURE";
  let verificationCalls = 0;
  const client = createPayPalClient(sandbox, {
    fetchImpl: async (url, init) => {
      if (url.endsWith("/token")) return Response.json({ access_token: "test-token", expires_in: 3600 });
      verificationCalls += 1;
      assert.match(url, /\/verify-webhook-signature$/);
      assert.ok(init.body.includes(`"webhook_event":${raw.toString("utf8")}`));
      assert.equal(JSON.parse(init.body).webhook_id, sandbox.webhookId);
      return Response.json({ verification_status: status });
    },
  });
  assert.equal(await client.verifyWebhook(raw, {}), null);
  assert.equal(verificationCalls, 0);
  assert.equal(await client.verifyWebhook(raw, headers), null);
  status = "SUCCESS";
  assert.deepEqual(await client.verifyWebhook(raw, headers), { id: "WH-1", event_type: "PAYMENT.TEST" });
});

test("PayPal approval URLs must belong to the configured PayPal environment", () => {
  const client = createPayPalClient(sandbox);
  const resource = (href) => ({ links: [{ rel: "approve", href }] });
  assert.equal(client.approvalUrl(resource("https://www.sandbox.paypal.com/checkout")), "https://www.sandbox.paypal.com/checkout");
  assert.throws(() => client.approvalUrl(resource("https://www.paypal.com/checkout")), /invalid approval page/);
  assert.throws(() => client.approvalUrl(resource("https://www.sandbox.paypal.com.evil.example/checkout")), /invalid approval page/);
});
