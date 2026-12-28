// The auto classifier's model (2026-12-02): the old free model was retired (no endpoints), so every "auto" request fell back to the local
// analysis. Its replacement is pinned to zero-retention hosts and held to the same check the guard applies to Zenith and Lumen's paid
// route. Only verified hosts are sent, and when the classifier cannot be used, scanAndClassifyPrompt returns the local analysis exactly as
// before. Nothing reaches the network: the router's documents and replies are fixtures.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:9/unused";
const guard = await import("../src/chat/route-policy-guard.js");
const { AUTO_CLASSIFIER_HOSTS, AUTO_CLASSIFIER_MODEL, guardedRoutes, routeAllowed, routeHostsToSend, routeInventory } = await import("../src/chat/route-inventory.js");
const { analyzePromptLayout, scanAndClassifyPrompt } = await import("../src/chat/auto-classifier.js");

const policy = (over = {}) => ({ training: false, trainingOpenRouter: false, retainsPrompts: false, canPublish: false, safetyRetention: false, ...over });
// The router's two documents for the model, shaped as the guard reads them (route-policy-guard.js).
function documents(model, hosts) {
  const endpointsJson = { data: { id: model, endpoints: hosts.map((h) => ({ name: `${h.name} | ${model}`, model_id: model, provider_name: h.name, tag: h.tag, pricing: { prompt: "0.00000002", completion: "0.00000004" }, context_length: 131072, status: 0 })) } };
  const records = hosts.map((h) => JSON.stringify({ model_variant_slug: model, provider_name: h.name, provider_info: { name: h.name, dataPolicy: h.dataPolicy }, data_policy: h.dataPolicy }).replace(/"/g, "\\\"")).join(",");
  return { endpointsJson, providersHtml: `<script>self.__next_f.push([1,"[${records}]"])</script>` };
}
const fetchFor = (docs) => async (url) => {
  if (String(url).endsWith("/endpoints")) return Response.json(docs.endpointsJson);
  if (String(url).endsWith("/providers")) return new Response(docs.providersHtml);
  return new Response("not found", { status: 404 });
};
const quiet = { info() {}, warn() {} };
const route = () => guardedRoutes().find((r) => r.route === "auto-classifier");
const verify = (docs) => guard.verifyRoutePolicy({ ...route(), fetchImpl: fetchFor(docs), log: quiet });
// The hosts as the router listed them when the model was chosen (2026-12-02): both pins state no training and no retention.
const compliant = () => documents(AUTO_CLASSIFIER_MODEL, [
  { name: "DeepInfra", tag: "deepinfra/fp8", dataPolicy: policy() },
  { name: "Groq", tag: "groq", dataPolicy: policy() },
]);

afterEach(() => guard.resetRoutePolicyStateForTests());

test("the classifier's model is no longer the retired free model, and its route is pinned, strict and zero-retention", () => {
  assert.notEqual(AUTO_CLASSIFIER_MODEL, "google/gemini-2.5-flash:free");
  assert.doesNotMatch(AUTO_CLASSIFIER_MODEL, /:free$/, "a paid endpoint, not a free one whose hosts may train");
  assert.deepEqual([...AUTO_CLASSIFIER_HOSTS], ["deepinfra/fp8", "groq"]);
  const entry = routeInventory().find((r) => r.route === "auto-classifier");
  assert.deepEqual(
    [entry.model, entry.mode, entry.gate, entry.requireZeroRetention, entry.verifiable, entry.hosts],
    [AUTO_CLASSIFIER_MODEL, "pinned", "strict", true, true, [...AUTO_CLASSIFIER_HOSTS]],
  );
  // The guard checks it with the same options as every other zero-retention route.
  assert.deepEqual(route(), { route: "auto-classifier", model: AUTO_CLASSIFIER_MODEL, mode: "pinned", hosts: [...AUTO_CLASSIFIER_HOSTS], requireFree: false, requireZeroRetention: true, accountExcludesTraining: true });
});

test("the chosen model passes the guard's zero-retention check, and a pin that retains or trains is ruled out", async () => {
  assert.equal(routeAllowed("auto-classifier"), false, "closed until verified");
  const ok = await verify(compliant());
  assert.deepEqual([ok.ok, ok.reason, ok.verifiedHosts], [true, "verified", ["deepinfra/fp8", "groq"]]);
  assert.equal(routeAllowed("auto-classifier"), true);
  assert.deepEqual(routeHostsToSend("auto-classifier"), ["deepinfra/fp8", "groq"]);

  // One pin starts retaining prompts: only the other is sent.
  await verify(documents(AUTO_CLASSIFIER_MODEL, [{ name: "DeepInfra", tag: "deepinfra/fp8", dataPolicy: policy({ retainsPrompts: true, retentionDays: 30 }) }, { name: "Groq", tag: "groq", dataPolicy: policy() }]));
  assert.deepEqual(routeHostsToSend("auto-classifier"), ["groq"]);
  // Both fail (retention, training): the route closes.
  const closed = await verify(documents(AUTO_CLASSIFIER_MODEL, [{ name: "DeepInfra", tag: "deepinfra/fp8", dataPolicy: policy({ safetyRetention: true }) }, { name: "Groq", tag: "groq", dataPolicy: policy({ training: true }) }]));
  assert.equal(closed.ok, false);
  assert.equal(routeAllowed("auto-classifier"), false);
  // Retention merely unstated is not zero retention.
  const unstated = await verify(documents(AUTO_CLASSIFIER_MODEL, [{ name: "DeepInfra", tag: "deepinfra/fp8", dataPolicy: policy({ retainsPrompts: undefined }) }]));
  assert.deepEqual([unstated.ok, unstated.reason], [false, "retention-not-zero"]);
});

test("once verified, the prompt goes to the chosen model pinned to the verified hosts only, with no fallbacks and no data collection", async () => {
  await verify(compliant());
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return Response.json({ choices: [{ message: { content: '{"complexity":"coding"}' } }] });
  };
  const result = await scanAndClassifyPrompt("Write a TypeScript debounce function", { apiKey: "fixture-key", fetchImpl });
  assert.deepEqual([result.complexity, result.classifierModel], ["coding", AUTO_CLASSIFIER_MODEL]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.model, AUTO_CLASSIFIER_MODEL);
  assert.deepEqual(sent[0].body.provider, { order: ["deepinfra/fp8", "groq"], only: ["deepinfra/fp8", "groq"], allow_fallbacks: false, data_collection: "deny" });
  assert.equal(sent[0].body.max_tokens, 25);
  assert.ok(sent[0].body.messages[1].content.length <= 500, "at most 500 characters of the prompt");
});

test("when the classifier cannot be used, scanAndClassifyPrompt returns the local analysis exactly as before", async () => {
  const prompts = ["hi", "Prove that the square root of 2 is irrational, step by step.", "```js\nconst x = 1;\n```\nWhy does this fail?"];
  let calls = 0;
  const counted = (respond) => async () => { calls += 1; return respond(); };
  for (const prompt of prompts) {
    const local = analyzePromptLayout(prompt);
    // No key; route unverified; route closed by evidence: nothing is sent.
    assert.deepEqual(await scanAndClassifyPrompt(prompt, { apiKey: null, fetchImpl: counted(() => Response.json({})) }), local);
    guard.resetRoutePolicyStateForTests();
    assert.deepEqual(await scanAndClassifyPrompt(prompt, { apiKey: "fixture-key", fetchImpl: counted(() => Response.json({})) }), local);
    await verify(documents(AUTO_CLASSIFIER_MODEL, [{ name: "DeepInfra", tag: "deepinfra/fp8", dataPolicy: policy({ training: true }) }]));
    assert.deepEqual(await scanAndClassifyPrompt(prompt, { apiKey: "fixture-key", fetchImpl: counted(() => Response.json({})) }), local);
    assert.equal(calls, 0, "no prompt left the server while the route was unavailable");
    // Verified, but the host fails, errors, times out or answers with something unusable: the local analysis, unchanged.
    await verify(compliant());
    for (const respond of [
      () => new Response("unavailable", { status: 503 }),
      () => { throw new Error("network down"); },
      () => Response.json({ choices: [{ message: { content: "not json" } }] }),
      () => Response.json({ choices: [{ message: { content: '{"complexity":"enormous"}' } }] }),
    ]) {
      assert.deepEqual(await scanAndClassifyPrompt(prompt, { apiKey: "fixture-key", fetchImpl: async () => respond() }), local);
    }
    guard.resetRoutePolicyStateForTests();
  }
});
