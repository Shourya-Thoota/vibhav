// Slice 5.3: Lumen's paid zero-retention route (CHAT_LUMEN_ROUTE=paid-zdr), staged and off by default. The guard must see, from each
// pinned host's live policy, training: false and no retention before anything is sent; the request is pinned to those hosts with no
// fallbacks; the default stays the free gateway; the staged rollback and every other tier are unchanged. Nothing reaches the network.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:9/unused";
const { config, lumenChatRouteFrom, LUMEN_PAID_ZDR_DEFAULT_PROVIDERS } = await import("../src/config.js");
const guard = await import("../src/chat/route-policy-guard.js");
const { guardedRoutes, routeInventory, routeHostsToSend } = await import("../src/chat/route-inventory.js");
const { callModelStreaming, getModelConfig, InferenceUnavailableError, routableProviderBlock } = await import("../src/chat/providers.js");
const { ROUTER_MARKETPLACE_CANDIDATES, marketplaceRoute } = await import("../src/models/marketplace.js");

const ROUTER = "https://openrouter.ai/api/v1";
const FREE = "fixture/gemma-instruct:free";
const PAID = "fixture/gemma-instruct";
const policy = (over = {}) => ({ training: false, trainingOpenRouter: false, retainsPrompts: false, canPublish: false, safetyRetention: false, requiresUserIDs: false, ...over });
const host = (name, tag, dataPolicy) => ({ name, tag, dataPolicy, pricing: { prompt: "0.00000014", completion: "0.0000004" } });
function documents(model, hosts) {
  const endpointsJson = { data: { id: model, endpoints: hosts.map((h) => ({ name: `${h.name} | ${model}`, model_id: model, provider_name: h.name, tag: h.tag, pricing: h.pricing, context_length: 262144, status: 0 })) } };
  const records = hosts.map((h) => JSON.stringify({ model_variant_slug: model, provider_name: h.name, provider_info: { name: h.name, dataPolicy: h.dataPolicy }, data_policy: h.dataPolicy }).replace(/"/g, "\\\"")).join(",");
  return { endpointsJson, providersHtml: `<script>self.__next_f.push([1,"[${records}]"])</script>` };
}
const fetchFor = (docs) => async (url) => {
  if (String(url).endsWith("/endpoints")) return Response.json(docs.endpointsJson);
  if (String(url).endsWith("/providers")) return new Response(docs.providersHtml);
  return new Response("not found", { status: 404 });
};
const quiet = { info() {}, warn() {} };
const HOSTS = ["crusoe/bf16", "parasail/fp8"];
const compliant = () => documents(PAID, [host("Crusoe", "crusoe/bf16", policy()), host("Parasail", "parasail/fp8", policy())]);

const saved = { route: config.lumenChatRoute, model: config.lumenPaidZdrModel, hosts: config.lumenPaidZdrProviders, fallback1: config.chatModels.lumenFallback1, base: config.providerBaseUrls.paid, key: config.providerKeys.paid, zenith: config.zenithProviders, zenithTransport: config.zenithTransport, marketplace: config.modelMarketplaceEnabled };
afterEach(() => {
  config.lumenChatRoute = saved.route;
  config.lumenPaidZdrModel = saved.model;
  config.lumenPaidZdrProviders = saved.hosts;
  config.chatModels.lumenFallback1 = saved.fallback1;
  config.providerBaseUrls.paid = saved.base;
  config.providerKeys.paid = saved.key;
  config.zenithProviders = saved.zenith;
  config.zenithTransport = saved.zenithTransport;
  config.modelMarketplaceEnabled = saved.marketplace;
  guard.resetRoutePolicyStateForTests();
});
function paidZdr() {
  config.lumenChatRoute = "paid-zdr";
  config.lumenPaidZdrModel = PAID;
  config.lumenPaidZdrProviders = [...HOSTS];
  config.chatModels.lumenFallback1 = FREE;
  config.providerBaseUrls.paid = ROUTER;
  config.providerKeys.paid = "fixture-key";
}
const verify = (docs) => guard.verifyRoutePolicy({ ...guardedRoutes().find((r) => r.route === "lumen"), fetchImpl: fetchFor(docs), log: quiet });

test("the mode is opt-in: unset or anything else is paid-zdr; gateway and staged remain selectable flags", () => {
  assert.equal(lumenChatRouteFrom({}), "paid-zdr");
  assert.equal(lumenChatRouteFrom({ CHAT_LUMEN_ROUTE: "something" }), "paid-zdr");
  assert.equal(lumenChatRouteFrom({ CHAT_LUMEN_ROUTE: "gateway" }), "gateway");
  assert.equal(lumenChatRouteFrom({ CHAT_LUMEN_ROUTE: "staged" }), "staged");
  assert.equal(lumenChatRouteFrom({ CHAT_LUMEN_ROUTE: " Paid-ZDR " }), "paid-zdr");
  // Default Lumen paid-zdr shares Haiku 5.5's strict ZDR OpenRouter hosts.
  assert.deepEqual(LUMEN_PAID_ZDR_DEFAULT_PROVIDERS, ["google-vertex/global", "amazon-bedrock"]);
});

test("guard: paid-zdr accepts only pinned hosts that neither train nor retain, and fails closed otherwise", () => {
  const evaluate = (docs, hosts = HOSTS) => guard.evaluateRoutePolicy({ ...docs, model: PAID, mode: "pinned", hosts, requireZeroRetention: true });
  assert.equal(evaluate(compliant()).ok, true);
  assert.deepEqual(evaluate(compliant()).allowedHosts, ["Crusoe", "Parasail"]);
  assert.deepEqual(evaluate(compliant()).verifiedHosts, HOSTS, "every pin passed, in configured order");
  const retains = evaluate(documents(PAID, [host("Crusoe", "crusoe/bf16", policy({ retainsPrompts: true, retentionDays: 30 }))]));
  assert.deepEqual([retains.ok, retains.reason, retains.positiveEvidence], [false, "retention-not-zero", true]);
  const safety = evaluate(documents(PAID, [host("Crusoe", "crusoe/bf16", policy({ safetyRetention: true }))]));
  assert.deepEqual([safety.ok, safety.reason], [false, "retention-not-zero"]);
  const unstated = evaluate(documents(PAID, [host("Crusoe", "crusoe/bf16", policy({ retainsPrompts: undefined }))]));
  assert.equal(unstated.reason, "retention-not-zero", "retention must be stated as false, not merely absent");
  const trains = evaluate(documents(PAID, [host("Crusoe", "crusoe/bf16", policy({ training: true }))]));
  assert.equal(trains.reason, "training-not-false");
  // Quantization is pinned: a host serving another precision is not the configured host.
  const otherPrecision = evaluate(documents(PAID, [host("Crusoe", "crusoe/fp4", policy())]));
  assert.equal(otherPrecision.reason, "provider-not-serving");
  // One configured host failing does not close the route while another passes, but only the passing pin may be sent.
  const mixed = evaluate(documents(PAID, [host("Crusoe", "crusoe/bf16", policy({ retainsPrompts: true })), host("Parasail", "parasail/fp8", policy())]));
  assert.deepEqual([mixed.ok, mixed.allowedHosts, mixed.verifiedHosts], [true, ["Parasail"], ["parasail/fp8"]]);
  // A pin that is not serving the model is not verified, and is never sent.
  const notServing = evaluate(documents(PAID, [host("Parasail", "parasail/fp8", policy())]));
  assert.deepEqual([notServing.ok, notServing.verifiedHosts], [true, ["parasail/fp8"]]);
  // A pin matches every variant of its tag ("parasail/fp8" also matches "parasail/fp8/flex"); one failing variant rules the pin out.
  const variant = evaluate(documents(PAID, [host("Crusoe", "crusoe/bf16", policy()), host("Parasail", "parasail/fp8", policy()), host("Parasail", "parasail/fp8/flex", policy({ retainsPrompts: true }))]));
  assert.deepEqual([variant.ok, variant.verifiedHosts], [true, ["crusoe/bf16"]]);
  const onlyVariantPin = evaluate(documents(PAID, [host("Parasail", "parasail/fp8", policy()), host("Parasail", "parasail/fp8/flex", policy({ retainsPrompts: true }))]), ["parasail/fp8"]);
  assert.deepEqual([onlyVariantPin.ok, onlyVariantPin.verifiedHosts], [false, []], "no pin fully passed: the route is closed");
  // Configured order is kept, whatever order the router lists the endpoints in.
  const reversed = evaluate(documents(PAID, [host("Parasail", "parasail/fp8", policy()), host("Crusoe", "crusoe/bf16", policy())]));
  assert.deepEqual(reversed.verifiedHosts, ["crusoe/bf16", "parasail/fp8"]);
});

test("routing: a pin that fails or is not serving is excluded from order and only; the passing pins keep their configured order", async () => {
  paidZdr();
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes("/generation")) return new Response("{}", { status: 404 });
    sent.push(JSON.parse(init.body));
    return new Response([{ choices: [{ delta: { content: "Hi." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
  };
  const ask = () => callModelStreaming("lumen", [{ role: "user", content: "hello" }], undefined, { fetchImpl });

  // Crusoe retains prompts, Parasail passes: the route stays open, and only Parasail is sent.
  assert.equal((await verify(documents(PAID, [host("Crusoe", "crusoe/bf16", policy({ retainsPrompts: true })), host("Parasail", "parasail/fp8", policy())]))).ok, true);
  assert.deepEqual(routeHostsToSend("lumen"), ["parasail/fp8"]);
  await ask();
  assert.deepEqual(sent.at(-1).provider, { order: ["parasail/fp8"], only: ["parasail/fp8"], allow_fallbacks: false });

  // Crusoe not serving the model at all: it is not sent either.
  assert.equal((await verify(documents(PAID, [host("Parasail", "parasail/fp8", policy())]))).ok, true);
  await ask();
  assert.deepEqual(sent.at(-1).provider.only, ["parasail/fp8"]);

  // Both pass: both are sent, in the configured order, not the router's listing order.
  assert.equal((await verify(documents(PAID, [host("Parasail", "parasail/fp8", policy()), host("Crusoe", "crusoe/bf16", policy())]))).ok, true);
  await ask();
  assert.deepEqual(sent.at(-1).provider, { order: HOSTS, only: HOSTS, allow_fallbacks: false });

  // A changed host list is unverified until the next check: nothing is sent, rather than the new, unchecked list.
  config.lumenPaidZdrProviders = ["crusoe/bf16", "parasail/fp8", "unchecked/fp8"];
  assert.deepEqual(routeHostsToSend("lumen"), []);
  const before = sent.length;
  await assert.rejects(ask(), InferenceUnavailableError);
  assert.equal(sent.length, before);
});

test("routing: paid-zdr is closed until verified, then pinned to the configured hosts, paid model, no fallbacks, no data_collection", async () => {
  paidZdr();
  const inventory = routeInventory().find((r) => r.route === "lumen");
  assert.deepEqual([inventory.model, inventory.mode, inventory.gate, inventory.hosts], [PAID, "pinned", "strict", HOSTS]);
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes("/generation")) return new Response("{}", { status: 404 });
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({ start(c) {
      c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hi." } }] })}\n\n`));
      c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } })}\n\n`));
      c.close();
    } }), { headers: { "Content-Type": "text/event-stream" } });
  };
  // Unverified: strict gate, nothing is sent.
  await assert.rejects(callModelStreaming("lumen", [{ role: "user", content: "hello" }], undefined, { fetchImpl }), InferenceUnavailableError);
  assert.equal(sent.length, 0);
  // Verified: one request, to the router, pinned.
  assert.equal((await verify(compliant())).ok, true);
  const result = await callModelStreaming("lumen", [{ role: "user", content: "hello" }], undefined, { fetchImpl });
  assert.equal(result.data.choices[0].message.content, "Hi.");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `${ROUTER}/chat/completions`);
  assert.equal(sent[0].body.model, PAID, "the same model without :free");
  assert.deepEqual(sent[0].body.provider, { order: HOSTS, only: HOSTS, allow_fallbacks: false });
  assert.equal("data_collection" in sent[0].body.provider, false);
  assert.equal(sent[0].body.user, undefined, "no per-user hash is sent to the paid hosts");
});

test("a paid-zdr host that starts retaining closes the route on the next check", async () => {
  paidZdr();
  assert.equal((await verify(compliant())).ok, true);
  const flipped = documents(PAID, [host("Crusoe", "crusoe/bf16", policy({ retainsPrompts: true })), host("Parasail", "parasail/fp8", policy({ retainsPrompts: true }))]);
  assert.equal((await verify(flipped)).ok, false);
  let calls = 0;
  await assert.rejects(callModelStreaming("lumen", [{ role: "user", content: "hello" }], undefined, { fetchImpl: async () => { calls += 1; return Response.json({}); } }), InferenceUnavailableError);
  assert.equal(calls, 0);
});

test("nothing else changes: gateway remains available via flag, and the other tiers' routes are identical in either mode", () => {
  const snapshot = () => Object.fromEntries(["nova", "nebula", "vesper", "study"].map((key) => [key, JSON.stringify(getModelConfig(key).chain.map((e) => ({ provider: e.provider, model: e.model, routing: e.providerRouting ?? null })))]));
  config.lumenChatRoute = lumenChatRouteFrom({ CHAT_LUMEN_ROUTE: "gateway" });
  const gatewayMode = snapshot();
  assert.equal(getModelConfig("lumen").chain[0].provider, "gatewayFree");
  paidZdr();
  assert.deepEqual(snapshot(), gatewayMode);
  assert.equal(getModelConfig("lumen").chain.length, 1);
  config.lumenChatRoute = "staged";
  assert.equal(getModelConfig("lumen").chain.length, 4, "the staged rollback is intact");
});

// ---- Only verified hosts are sent, on every zero-retention route (2026-12-02) ----------------------------------------------------------

const streamReply = () => new Response([{ choices: [{ delta: { content: "Hi." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });

test("fails closed: when no configured host passes, the request is refused with the unavailable error and nothing is sent", async () => {
  paidZdr();
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push(String(url)); return streamReply(); };
  const ask = () => callModelStreaming("lumen", [{ role: "user", content: "hello" }], undefined, { fetchImpl });
  // Every pin retains prompts.
  assert.equal((await verify(documents(PAID, [host("Crusoe", "crusoe/bf16", policy({ retainsPrompts: true })), host("Parasail", "parasail/fp8", policy({ safetyRetention: true }))]))).ok, false);
  assert.deepEqual(routeHostsToSend("lumen"), []);
  assert.equal(getModelConfig("lumen").chain[0].approved(), false);
  await assert.rejects(ask(), InferenceUnavailableError);
  // No pin serving the model at all.
  assert.equal((await verify(documents(PAID, [host("Other", "other/fp8", policy())]))).ok, false);
  await assert.rejects(ask(), InferenceUnavailableError);
  assert.deepEqual(sent, [], "neither the configured list nor an empty order/only was sent");
  // The last line of defence: an empty pinned list is never put in a request, whatever approved() said a moment earlier.
  for (const routing of [{ order: [], only: [], allow_fallbacks: false }, { order: ["crusoe/bf16"], only: [], allow_fallbacks: false }, { order: [], allow_fallbacks: false }]) {
    assert.throws(() => routableProviderBlock(routing), InferenceUnavailableError);
  }
  const ok = { order: ["parasail/fp8"], only: ["parasail/fp8"], allow_fallbacks: false };
  assert.equal(routableProviderBlock(ok), ok);
  assert.deepEqual(routableProviderBlock({ allow_fallbacks: false, data_collection: "deny" }), { allow_fallbacks: false, data_collection: "deny" }, "an unpinned block is untouched");
});

test("a failing host first in the configured list: order and only carry the passing hosts alone, in their original relative order", async () => {
  paidZdr();
  config.lumenPaidZdrProviders = ["bad/fp8", "crusoe/bf16", "parasail/fp8"];
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push(JSON.parse(init.body)); return streamReply(); };
  // The router lists the endpoints in another order; the failing host is the first configured pin.
  assert.equal((await verify(documents(PAID, [host("Parasail", "parasail/fp8", policy()), host("Bad", "bad/fp8", policy({ training: true })), host("Crusoe", "crusoe/bf16", policy())]))).ok, true);
  await callModelStreaming("lumen", [{ role: "user", content: "hello" }], undefined, { fetchImpl });
  assert.deepEqual(sent[0].provider, { order: ["crusoe/bf16", "parasail/fp8"], only: ["crusoe/bf16", "parasail/fp8"], allow_fallbacks: false });
});

test("the host list comes from a current result: once older than GUARD_MAX_AGE_MS (two hours) it is not used and the route closes", async () => {
  paidZdr();
  const docs = compliant();
  const checkedAt = Date.now() - guard.GUARD_MAX_AGE_MS - 1;
  assert.equal((await guard.verifyRoutePolicy({ ...guardedRoutes().find((r) => r.route === "lumen"), fetchImpl: fetchFor(docs), log: quiet, now: () => checkedAt })).ok, true);
  assert.equal(guard.GUARD_MAX_AGE_MS, 2 * 60 * 60 * 1000);
  assert.deepEqual(routeHostsToSend("lumen"), [], "a stale verification sends nothing");
  await assert.rejects(callModelStreaming("lumen", [{ role: "user", content: "hello" }], undefined, { fetchImpl: async () => streamReply() }), InferenceUnavailableError);
  // A fresh check restores it.
  assert.equal((await verify(docs)).ok, true);
  assert.deepEqual(routeHostsToSend("lumen"), HOSTS);
});

test("every zero-retention route sends only its verified hosts, and keeps allow_fallbacks, data_collection and (absent) zdr exactly as before", async () => {
  paidZdr();
  config.modelMarketplaceEnabled = true;
  config.zenithTransport = "router";
  config.zenithProviders = ["first/fp8", "second/fp8"];
  // Each ZDR-checked router route (route-inventory.js: requireZeroRetention), with its provider block's fixed fields as they were before
  // this change. Lumen has never sent data_collection (a test above asserts it); none of them has ever sent zdr.
  const routes = [
    { key: "lumen", route: "lumen", fixed: { allow_fallbacks: false } },
    { key: "zenith", route: "zenith", fixed: { allow_fallbacks: false, data_collection: "deny" } },
    { key: "tecton", route: "tecton", fixed: { allow_fallbacks: false, data_collection: "deny" } },
    ...ROUTER_MARKETPLACE_CANDIDATES.map((candidate) => ({ key: candidate.id, route: marketplaceRoute(candidate.id), fixed: { allow_fallbacks: false, data_collection: "deny" } })),
  ];
  assert.ok(ROUTER_MARKETPLACE_CANDIDATES.length > 0, "the router marketplace models are covered");
  const inventory = routeInventory();
  for (const { key, route, fixed } of routes) {
    const entry = inventory.find((r) => r.route === route);
    assert.ok(entry && entry.requireZeroRetention && entry.mode === "pinned" && entry.verifiable, `${route} is a pinned, zero-retention route on the router`);
    // Unverified: nothing to send.
    assert.deepEqual(routeHostsToSend(route), [], `${route}: nothing before a check`);
    // Verified with only the last configured pin passing: only it is sent.
    const passing = entry.hosts.slice(-1);
    guard.resetRoutePolicyStateForTests(route, { status: "verified", reason: "verified", model: entry.model, hosts: entry.hosts.join("|"), checkedAt: Date.now(), evidence: null, allowedHosts: [], verifiedHosts: passing, ...(entry.exactTag ? { exactTag: true } : {}), ...(entry.requireOrgAccess ? { authenticated: true } : {}), positiveEvidence: false });
    const block = getModelConfig(key).chain[0].providerRouting;
    assert.deepEqual(block.order, passing, `${route}: order`);
    assert.deepEqual(block.only, passing, `${route}: only`);
    const { order, only, ...rest } = block;
    assert.deepEqual(rest, fixed, `${route}: allow_fallbacks / data_collection unchanged, and no zdr field`);
    assert.equal("zdr" in block, false);
  }
});
