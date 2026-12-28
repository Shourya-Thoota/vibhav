import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  config,
  ANTHROPIC_HAIKU_ZDR_ROUTE,
  LUMEN_PAID_ZDR_DEFAULT_MODEL,
  LUMEN_PAID_ZDR_DEFAULT_PROVIDERS,
  VESPER_DEFAULT_MODEL,
  VESPER_DEFAULT_PROVIDERS,
  ZENITH_DEFAULT_MODEL,
  ZENITH_DEFAULT_PROVIDERS,
  lumenChatRouteFrom,
} from "../src/config.js";
import {
  MARKETPLACE_ROUTES,
  ZENITH_CANDIDATES,
  ZENITH_DISABLED_CANDIDATES,
  buildPickerLineup,
  marketplaceCandidate,
  marketplaceListing,
  marketplaceRoute,
} from "../src/models/marketplace.js";
import {
  HOUSE_MIN_PLAN,
  HOUSE_MODELS,
  PICKER_SECTIONS,
  THIRD_PARTY_MODELS,
  THIRD_PARTY_PROVIDERS,
  inheritedThinkingLevel,
  planIncludesThirdPartyModel,
  resolveMarketplaceThinking,
  thirdPartyMinPlan,
  thirdPartyReplacement,
} from "../frontend/src/model-marketplace.js";
import { guardedRoutes, routeAllowed, routeHostsToSend, routeInventory, routeInventoryReport, zenithRouteState } from "../src/chat/route-inventory.js";
import * as guard from "../src/chat/route-policy-guard.js";
import { inferencePolicyReport } from "../src/chat/policy-report.js";
import { reasoningParameter } from "../src/chat/reasoning-effort.js";
import { normalizeModelKey } from "../src/chat/model-keys.js";
import {
  InferenceUnavailableError,
  callModelStreaming,
  callModelWithFallback,
  getModelConfig,
} from "../src/chat/providers.js";

const ROUTER_BASE = "https://openrouter.ai/api/v1";
const policy = (over = {}) => ({
  training: false,
  trainingOpenRouter: false,
  retainsPrompts: false,
  canPublish: false,
  safetyRetention: false,
  requiresUserIDs: false,
  ...over,
});
const host = (name, tag, dataPolicy, pricing = { prompt: "0.000001", completion: "0.000005" }, attestations = []) => ({ name, tag, dataPolicy, pricing, attestations });
function documents(model, hosts) {
  const endpointsJson = {
    data: {
      id: model,
      architecture: { input_modalities: ["text", "image", "file"] },
      endpoints: hosts.map((h) => ({
        name: `${h.name} | ${model}`,
        model_id: model,
        provider_name: h.name,
        tag: h.tag,
        pricing: h.pricing,
        context_length: 1_000_000,
        supported_parameters: ["tools", "reasoning"],
        status: 0,
      })),
    },
  };
  const records = hosts
    .map((h) => JSON.stringify({
      model_variant_slug: model,
      provider_name: h.name,
      provider_slug: h.tag,
      required_attestation_types: h.attestations ?? [],
      provider_info: { name: h.name, slug: h.tag, requiredAttestationTypes: h.attestations ?? [], dataPolicy: h.dataPolicy },
      data_policy: h.dataPolicy,
    }).replace(/"/g, "\\\""))
    .join(",");
  return { endpointsJson, providersHtml: `<script>self.__next_f.push([1,"[${records}]"])</script>` };
}
const verifyRoute = async (routeName, docs, cfg = config) => {
  const entry = guardedRoutes(cfg).find((r) => r.route === routeName);
  assert.ok(entry, `${routeName} must be in guardedRoutes`);
  return guard.verifyRoutePolicy({
    ...entry,
    fetchImpl: async (url) => {
      if (String(url).endsWith("/endpoints")) return Response.json(docs.endpointsJson);
      if (String(url).endsWith("/models")) return Response.json({ data: [{ id: entry.model, architecture: { input_modalities: ["text", "image", "file"] } }] });
      return new Response(docs.providersHtml);
    },
    log: { info() {}, warn() {} },
  });
};

const saved = {
  lumenRoute: config.lumenChatRoute,
  lumenModel: config.lumenPaidZdrModel,
  lumenHosts: config.lumenPaidZdrProviders,
  vesperTransport: config.vesperTransport,
  vesperModel: config.chatModels.vesper,
  vesperHosts: config.vesperProviders,
  vesperPolicy: config.vesperDataPolicyVerified,
  zenithTransport: config.zenithTransport,
  zenithDirectZdrVerified: config.zenithDirectZdrVerified,
  zenithModel: config.chatModels.zenith,
  zenithHosts: config.zenithProviders,
  paidBase: config.providerBaseUrls.paid,
  paidKey: config.providerKeys.paid,
  studyBase: config.providerBaseUrls.study,
  studyKey: config.providerKeys.study,
};

afterEach(() => {
  config.lumenChatRoute = saved.lumenRoute;
  config.lumenPaidZdrModel = saved.lumenModel;
  config.lumenPaidZdrProviders = saved.lumenHosts;
  config.vesperTransport = saved.vesperTransport;
  config.chatModels.vesper = saved.vesperModel;
  config.vesperProviders = saved.vesperHosts;
  config.vesperDataPolicyVerified = saved.vesperPolicy;
  config.zenithTransport = saved.zenithTransport;
  config.zenithDirectZdrVerified = saved.zenithDirectZdrVerified;
  config.chatModels.zenith = saved.zenithModel;
  config.zenithProviders = saved.zenithHosts;
  config.providerBaseUrls.paid = saved.paidBase;
  config.providerKeys.paid = saved.paidKey;
  config.providerBaseUrls.study = saved.studyBase;
  config.providerKeys.study = saved.studyKey;
  guard.resetRoutePolicyStateForTests();
});

test("house tier names, mappings, Zenith Sol block, and Haiku/Lumen shared route definition", () => {
  assert.deepEqual(HOUSE_MODELS.map((m) => [m.id, m.name]), [
    ["lumen", "Lumen"],
    ["vesper", "Vulcan"],
    ["zenith", "Zenith"],
  ]);
  assert.equal(LUMEN_PAID_ZDR_DEFAULT_MODEL, "anthropic/claude-haiku-5.5");
  assert.deepEqual(LUMEN_PAID_ZDR_DEFAULT_PROVIDERS, ["google-vertex/global", "amazon-bedrock"]);
  assert.equal(lumenChatRouteFrom({}), "paid-zdr");

  // Haiku 5.5 and Lumen must share the exact same route definition object.
  assert.equal(MARKETPLACE_ROUTES["claude-haiku-5.5"], ANTHROPIC_HAIKU_ZDR_ROUTE);
  assert.equal(MARKETPLACE_ROUTES["claude-haiku-5.5"].model, "anthropic/claude-haiku-5.5");
  assert.deepEqual(MARKETPLACE_ROUTES["claude-haiku-5.5"].hosts, ["google-vertex/global", "amazon-bedrock"]);

  config.lumenChatRoute = "paid-zdr";
  const routes = Object.fromEntries(routeInventory({ ...config, lumenChatRoute: "paid-zdr", lumenPaidZdrModel: "", lumenPaidZdrProviders: undefined }).map((r) => [r.route, r]));
  assert.equal(routes.lumen.model, MARKETPLACE_ROUTES["claude-haiku-5.5"].model);
  assert.deepEqual(routes.lumen.hosts, MARKETPLACE_ROUTES["claude-haiku-5.5"].hosts);
  assert.equal(routes.lumen.requireZeroRetention, true);
  assert.equal(routes.lumen.gate, "strict");

  // Vulcan -> openai/gpt-6.1-terra (Azure strict ZDR); Zenith -> direct OpenAI Responses gpt-6.2-sol (closed until project ZDR is verified).
  assert.equal(VESPER_DEFAULT_MODEL, "openai/gpt-6.1-terra");
  assert.deepEqual(VESPER_DEFAULT_PROVIDERS, ["azure"]);
  assert.equal(ZENITH_DEFAULT_MODEL, "gpt-6.2-sol");
  assert.equal(config.zenithTransport, "direct");
  assert.equal(config.zenithDirectZdrVerified, false);
  assert.deepEqual(ZENITH_DEFAULT_PROVIDERS, []);
  assert.deepEqual(ZENITH_CANDIDATES[0], { transport: "direct", connection: "study", api: "responses", model: "gpt-6.2-sol", store: false });
  assert.deepEqual(ZENITH_DISABLED_CANDIDATES, [
    { model: "openai/gpt-6.2-sol", reason: "retention-not-zero" },
    { model: "google/gemini-4-neon", reason: "policy-not-found" },
  ]);
  assert.equal(HOUSE_MIN_PLAN.zenith, "max");
  assert.deepEqual(buildPickerLineup({ plan: "max", marketplaceEnabled: false }).house.map((m) => [m.id, m.name, m.allowed]), [
    ["lumen", "Lumen", true],
    ["vesper", "Vulcan", true],
    ["zenith", "Zenith", true],
  ]);
  assert.deepEqual(reasoningParameter("gpt-6.2-sol", "max"), { effort: "max" });
});

test("#43 Anthropic catalog: Haiku 5.5, Sonnet 5.6, and Opus 5.5 are present with local mark; Fable stays excluded", () => {
  assert.ok(PICKER_SECTIONS.some((s) => s.id === "anthropic" && s.label === "Anthropic"));
  assert.ok(THIRD_PARTY_PROVIDERS.some((p) => p.id === "anthropic" && p.logo === "anthropic"));
  assert.ok(fs.existsSync("frontend/public/brand/providers/anthropic.png"));

  const anthropicModels = THIRD_PARTY_MODELS.filter((m) => m.provider === "anthropic");
  assert.deepEqual(
    anthropicModels.map((m) => [m.id, m.name, m.minPlan]),
    [
      ["claude-haiku-5.5", "Haiku 5.5", "plus"],
      ["claude-sonnet-5.6", "Sonnet 5.6", "pro"],
      ["claude-opus-5.5", "Opus 5.5", "max"],
    ],
  );
  assert.equal(thirdPartyMinPlan("claude-haiku-5.5"), "plus");
  assert.equal(planIncludesThirdPartyModel("free", "claude-haiku-5.5"), false);
  assert.equal(planIncludesThirdPartyModel("plus", "claude-haiku-5.5"), true);
  assert.equal(planIncludesThirdPartyModel("plus", "claude-sonnet-5.6"), false);
  assert.equal(planIncludesThirdPartyModel("pro", "claude-sonnet-5.6"), true);
  assert.equal(planIncludesThirdPartyModel("pro", "claude-opus-5.5"), false);
  assert.equal(planIncludesThirdPartyModel("max", "claude-opus-5.5"), true);

  // Fable is completely absent from shipped models and routes.
  assert.equal(THIRD_PARTY_MODELS.some((m) => /fable/i.test(m.id) || /fable/i.test(m.name)), false);
  assert.equal(MARKETPLACE_ROUTES["claude-fable-5.2"], undefined);

  // Picker lineup exposes Anthropic models only after strict ZDR verification.
  guard.resetRoutePolicyStateForTests();
  assert.equal(buildPickerLineup({ plan: "max" }).providers.some((p) => p.id === "anthropic"), false);
  for (const id of ["claude-haiku-5.5", "claude-sonnet-5.6", "claude-opus-5.5"]) {
    const r = MARKETPLACE_ROUTES[id];
    guard.resetRoutePolicyStateForTests(marketplaceRoute(id), {
      status: "verified",
      reason: "verified",
      model: r.model,
      hosts: r.hosts.join("|"),
      checkedAt: Date.now(),
      allowedHosts: [...r.hosts],
      verifiedHosts: [...r.hosts],
      evidence: { endpoint: { context_length: 1_000_000, supported_parameters: ["tools", "reasoning"], pricing: { prompt: "0.000001", completion: "0.000005" } }, inputModalities: ["text", "image"] },
      positiveEvidence: false,
    });
  }
  const lineup = buildPickerLineup({ plan: "pro" });
  const anthropic = lineup.providers.find((p) => p.id === "anthropic");
  assert.ok(anthropic);
  assert.deepEqual(anthropic.models.map((m) => [m.id, m.allowed]), [
    ["claude-haiku-5.5", true],
    ["claude-sonnet-5.6", true],
    ["claude-opus-5.5", false],
  ]);
});

test("endpoint policy evaluation: Claude passes Google/Bedrock only, GPT-6.1 Terra passes Azure only, Sol & Fable fail strict ZDR", () => {
  // Claude models: Google & Bedrock have zero retention, Anthropic/Azure retain.
  for (const model of ["anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.6", "anthropic/claude-opus-5.5"]) {
    const res = guard.evaluateRoutePolicy({
      ...documents(model, [
        host("Google", "google-vertex/global", policy()),
        host("Amazon Bedrock", "amazon-bedrock", policy()),
        host("Anthropic", "anthropic", policy({ retainsPrompts: true, retentionDays: 30 })),
        host("Azure", "azure", policy({ retainsPrompts: true, retentionDays: 30 })),
      ]),
      model,
      mode: "pinned",
      hosts: ["google-vertex/global", "amazon-bedrock"],
      requireZeroRetention: true,
    });
    assert.deepEqual([res.ok, res.verifiedHosts], [true, ["google-vertex/global", "amazon-bedrock"]], model);
  }

  // openai/gpt-6.1-terra: only Azure passes strict ZDR; OpenAI has safetyRetention, Google retains.
  const terraAzure = guard.evaluateRoutePolicy({
    ...documents("openai/gpt-6.1-terra", [
      host("Azure", "azure", policy()),
      host("OpenAI", "openai", policy({ safetyRetention: true, retainsPrompts: true })),
      host("Google", "google-vertex/global", policy({ retainsPrompts: true, retentionDays: 30 })),
    ]),
    model: "openai/gpt-6.1-terra",
    mode: "pinned",
    hosts: ["azure"],
    requireZeroRetention: true,
  });
  assert.deepEqual([terraAzure.ok, terraAzure.verifiedHosts], [true, ["azure"]]);

  const terraOpenAIOnly = guard.evaluateRoutePolicy({
    ...documents("openai/gpt-6.1-terra", [host("OpenAI", "openai", policy({ safetyRetention: true }))]),
    model: "openai/gpt-6.1-terra",
    mode: "pinned",
    hosts: ["openai"],
    requireZeroRetention: true,
  });
  assert.deepEqual([terraOpenAIOnly.ok, terraOpenAIOnly.reason], [false, "retention-not-zero"]);

  // openai/gpt-6.2-sol (Zenith candidate): every endpoint retains or has safety retention -> blocked, no fallback.
  const solCheck = guard.evaluateRoutePolicy({
    ...documents("openai/gpt-6.2-sol", [
      host("OpenAI", "openai", policy({ retainsPrompts: true, safetyRetention: true })),
      host("Azure", "azure", policy({ safetyRetention: true })),
      host("Google", "google-vertex/global", policy({ retainsPrompts: true, retentionDays: 30 })),
      host("Amazon Bedrock", "amazon-bedrock", policy({ retainsPrompts: true, retentionDays: 30 })),
    ]),
    model: "openai/gpt-6.2-sol",
    mode: "pinned",
    hosts: ["openai", "azure", "google-vertex/global", "amazon-bedrock"],
    requireZeroRetention: true,
  });
  assert.deepEqual([solCheck.ok, solCheck.reason, solCheck.positiveEvidence, solCheck.verifiedHosts], [false, "no-compliant-host", true, []]);

  // anthropic/claude-fable-5.2: every endpoint retains -> blocked.
  const fableCheck = guard.evaluateRoutePolicy({
    ...documents("anthropic/claude-fable-5.2", [
      host("Anthropic", "anthropic", policy({ retainsPrompts: true, retentionDays: 30 })),
      host("Google", "google-vertex/global", policy({ retainsPrompts: true, retentionDays: 30 })),
    ]),
    model: "anthropic/claude-fable-5.2",
    mode: "pinned",
    hosts: ["google-vertex/global", "anthropic"],
    requireZeroRetention: true,
  });
  assert.deepEqual([fableCheck.ok, fableCheck.reason, fableCheck.positiveEvidence], [false, "no-compliant-host", true]);
});

test("mocked outbound requests send exact model IDs and strict ZDR provider pins, and blocked routes send zero requests", async () => {
  config.providerBaseUrls.paid = ROUTER_BASE;
  config.providerKeys.paid = "test-openrouter-key";
  config.lumenChatRoute = "paid-zdr";
  config.lumenPaidZdrModel = "anthropic/claude-haiku-5.5";
  config.lumenPaidZdrProviders = ["google-vertex/global", "amazon-bedrock"];
  config.vesperTransport = "router";
  config.chatModels.vesper = "openai/gpt-6.1-terra";
  config.vesperProviders = ["azure"];
  config.zenithTransport = "router";
  config.chatModels.zenith = "google/gemini-4-neon";
  config.zenithProviders = ["google-vertex/workspace-zdr"];

  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes("/generation")) return new Response("{}", { status: 404 });
    sent.push(JSON.parse(init.body));
    return Response.json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
  };

  // Unverified routes send zero outbound requests (fail closed).
  guard.resetRoutePolicyStateForTests();
  for (const key of ["lumen", "vesper", "zenith", "claude-haiku-5.5", "claude-sonnet-5.6", "claude-opus-5.5"]) {
    assert.equal(routeAllowed(key.startsWith("claude-") ? marketplaceRoute(key) : key), false, `${key} starts closed`);
    await assert.rejects(callModelWithFallback(key, [{ role: "user", content: "hi" }], undefined, { fetchImpl }), InferenceUnavailableError);
  }
  assert.equal(sent.length, 0, "blocked unverified routes make 0 outbound calls");

  // Verify compliant hosts for verifiable public routes; private Neon workspace tags never appear in public /providers HTML, so Neon stays unavailable.
  assert.equal((await verifyRoute("lumen", documents("anthropic/claude-haiku-5.5", [host("Google", "google-vertex/global", policy()), host("Amazon Bedrock", "amazon-bedrock", policy())]))).ok, true);
  assert.equal((await verifyRoute("vesper", documents("openai/gpt-6.1-terra", [host("Azure", "azure", policy()), host("OpenAI", "openai", policy({ safetyRetention: true }))]))).ok, true);
  const zenithPublicOnly = documents("google/gemini-4-neon", [
    host("Google", "google-vertex/public-other", policy()),
    host("Google", "google-vertex/global", policy({ safetyRetention: true })),
    host("Google AI Studio", "google-ai-studio", policy({ retainsPrompts: true, retentionDays: 55 })),
  ]);
  const zenithWorkspaceOnly = {
    endpointsJson: {
      data: {
        id: "google/gemini-4-neon",
        architecture: { input_modalities: ["text", "image", "file"] },
        endpoints: [
          {
            name: "Google | google/gemini-4-neon",
            model_id: "google/gemini-4-neon",
            provider_name: "Google",
            tag: "google-vertex/workspace-zdr",
            pricing: { prompt: "0.000001", completion: "0.000005" },
            context_length: 1_000_000,
            max_completion_tokens: 65536,
            supported_parameters: ["tools", "reasoning"],
            status: 0,
          },
          ...zenithPublicOnly.endpointsJson.data.endpoints,
        ],
      },
    },
    providersHtml: zenithPublicOnly.providersHtml,
  };
  assert.equal(zenithWorkspaceOnly.providersHtml.includes("workspace-zdr"), false);
  const zenithCheck = await verifyRoute("zenith", zenithWorkspaceOnly);
  assert.equal(zenithCheck.ok, false);
  assert.equal(zenithCheck.reason, "policy-not-found");
  assert.deepEqual(zenithCheck.evidence.missingPolicyFlags, ["retainsPrompts", "safetyRetention", "training", "canPublish"]);
  assert.equal(routeAllowed("zenith"), false);
  await assert.rejects(callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl }), InferenceUnavailableError);
  assert.equal(sent.length, 0, "blocked private Neon route without documented policy flags sends 0 calls and no fallback");

  for (const [id, model] of [
    ["claude-haiku-5.5", "anthropic/claude-haiku-5.5"],
    ["claude-sonnet-5.6", "anthropic/claude-sonnet-5.6"],
    ["claude-opus-5.5", "anthropic/claude-opus-5.5"],
  ]) {
    assert.equal((await verifyRoute(marketplaceRoute(id), documents(model, [host("Google", "google-vertex/global", policy()), host("Amazon Bedrock", "amazon-bedrock", policy())]))).ok, true);
  }

  for (const [key, expectedModel, expectedOnly, expectDataCollectionDeny] of [
    ["lumen", "anthropic/claude-haiku-5.5", ["google-vertex/global", "amazon-bedrock"], false],
    ["claude-haiku-5.5", "anthropic/claude-haiku-5.5", ["google-vertex/global", "amazon-bedrock"], true],
    ["claude-sonnet-5.6", "anthropic/claude-sonnet-5.6", ["google-vertex/global", "amazon-bedrock"], true],
    ["claude-opus-5.5", "anthropic/claude-opus-5.5", ["google-vertex/global", "amazon-bedrock"], true],
    ["vesper", "openai/gpt-6.1-terra", ["azure"], true],
  ]) {
    await callModelWithFallback(key, [{ role: "user", content: "hi" }], undefined, { fetchImpl });
    const req = sent.at(-1);
    assert.equal(req.model, expectedModel, `${key} outbound model`);
    assert.deepEqual(req.provider.order, expectedOnly, `${key} provider order`);
    assert.deepEqual(req.provider.only, expectedOnly, `${key} provider only`);
    assert.equal(req.provider.allow_fallbacks, false, `${key} no fallbacks`);
    if (expectDataCollectionDeny) assert.equal(req.provider.data_collection, "deny", `${key} deny collection`);
  }

  // If Azure flips to safetyRetention: true for Vulcan, Vulcan closes immediately and makes zero calls.
  const callsBeforeFlip = sent.length;
  assert.equal((await verifyRoute("vesper", documents("openai/gpt-6.1-terra", [host("Azure", "azure", policy({ safetyRetention: true }))]))).ok, false);
  assert.deepEqual(routeHostsToSend("vesper"), []);
  await assert.rejects(callModelStreaming("vesper", [{ role: "user", content: "hi" }], undefined, { fetchImpl }), InferenceUnavailableError);
  assert.equal(sent.length, callsBeforeFlip, "re-blocked route sends 0 calls");
});

test("Zenith openai/gpt-6.2-sol fails strict ZDR across Azure regional endpoints and unverified openai/zdr", () => {
  // Regular OpenAI and Azure endpoints (openai, openai/fast, openai/ultrafast, azure, azure/us, azure/eu) enforce safetyRetention: true or retain prompts.
  for (const retainingHost of [
    host("OpenAI", "openai", policy({ retainsPrompts: true, retentionDays: 30, safetyRetention: true })),
    host("OpenAI", "openai/fast", policy({ safetyRetention: true })),
    host("OpenAI", "openai/ultrafast", policy({ safetyRetention: true })),
    host("Azure", "azure", policy({ safetyRetention: true })),
    host("Azure", "azure/us", policy({ safetyRetention: true })),
    host("Azure", "azure/eu", policy({ safetyRetention: true })),
  ]) {
    const res = guard.evaluateRoutePolicy({
      ...documents("openai/gpt-6.2-sol", [retainingHost]),
      model: "openai/gpt-6.2-sol",
      mode: "pinned",
      hosts: [retainingHost.tag],
      requireZeroRetention: true,
      exactTag: true,
    });
    assert.deepEqual([res.ok, res.reason, res.verifiedHosts], [false, "retention-not-zero", []], retainingHost.tag);
  }
  // OpenAI's approval-gated openai/zdr endpoints (required_attestation_types: ["openai_zdr_access"]) are omitted from public /endpoints.
  const zdrOmitted = guard.evaluateRoutePolicy({
    ...documents("openai/gpt-6.2-sol", [
      host("OpenAI", "openai", policy({ safetyRetention: true })),
      host("Azure", "azure", policy({ safetyRetention: true })),
      host("Google", "google-vertex/global", policy({ retainsPrompts: true, retentionDays: 30 })),
    ]),
    model: "openai/gpt-6.2-sol",
    mode: "pinned",
    hosts: ["openai/zdr", "openai/zdr/fast", "openai/zdr/ultrafast"],
    requireZeroRetention: true,
    exactTag: true,
    authenticatedEndpoints: true,
  });
  assert.deepEqual([zdrOmitted.ok, zdrOmitted.reason, zdrOmitted.allowedHosts], [false, "provider-not-serving", []]);
});

test("exact endpoint-tag & provider_slug matching distinguishes openai/zdr siblings and refuses public-only or stale org evidence", async (t) => {
  const prevModel = config.chatModels.zenith;
  const prevHosts = config.zenithProviders;
  const prevPaidBase = config.providerBaseUrls.paid;
  const prevPaidKey = config.providerKeys.paid;
  t.after(() => {
    config.chatModels.zenith = prevModel;
    config.zenithProviders = prevHosts;
    config.providerBaseUrls.paid = prevPaidBase;
    config.providerKeys.paid = prevPaidKey;
    guard.resetRoutePolicyStateForTests();
  });

  // 1. Default Zenith model is direct gpt-6.2-sol with project ZDR unverified; router Sol/Neon remain disabled.
  assert.equal(ZENITH_DEFAULT_MODEL, "gpt-6.2-sol");
  assert.deepEqual(ZENITH_DEFAULT_PROVIDERS, []);
  assert.ok(ZENITH_DISABLED_CANDIDATES.some((c) => c.model === "openai/gpt-6.2-sol" && c.reason === "retention-not-zero"));

  // 2. Unit check: exactTag separates openai/zdr, openai/zdr/fast, openai/zdr/ultrafast, and never matches shared "OpenAI" display name.
  for (const configured of ["openai/zdr", "openai/zdr/fast", "openai/zdr/ultrafast"]) {
    for (const candidateTag of ["openai/zdr", "openai/zdr/fast", "openai/zdr/ultrafast", "openai", "openai/fast"]) {
      const matched = guard.hostMatches(configured, { provider_name: "OpenAI", tag: candidateTag }, { exactTag: true });
      assert.equal(matched, configured === candidateTag, `exactTag ${configured} vs ${candidateTag}`);
    }
    assert.equal(guard.hostMatches("OpenAI", { provider_name: "OpenAI", tag: configured }, { exactTag: true }), false);
  }
  // Even without exactTag, 3-segment tags must not match different 3rd segments or 2-segment parents.
  assert.equal(guard.hostMatches("openai/zdr/fast", { provider_name: "OpenAI", tag: "openai/zdr" }), false);
  assert.equal(guard.hostMatches("openai/zdr/fast", { provider_name: "OpenAI", tag: "openai/zdr/ultrafast" }), false);

  // Full providers page with all OpenAI & Azure Sol variants (safety-retaining siblings + strict-ZDR attestation siblings).
  const fullSolPage = documents("openai/gpt-6.2-sol", [
    host("OpenAI", "openai", policy({ retainsPrompts: true, retentionDays: 30, safetyRetention: true })),
    host("OpenAI", "openai/fast", policy({ safetyRetention: true })),
    host("OpenAI", "openai/ultrafast", policy({ safetyRetention: true })),
    host("OpenAI", "openai/zdr", policy(), undefined, ["openai_zdr_access"]),
    host("OpenAI", "openai/zdr/fast", policy(), undefined, ["openai_zdr_access"]),
    host("OpenAI", "openai/zdr/ultrafast", policy(), undefined, ["openai_zdr_access"]),
    host("Azure", "azure", policy({ safetyRetention: true })),
    host("Azure", "azure/us", policy({ safetyRetention: true })),
    host("Azure", "azure/eu", policy({ safetyRetention: true })),
  ]);

  // 3. policiesFromProvidersPage isolates exact provider_slug and rejects shared "OpenAI" display-name-only records under exactSlug.
  const zdrPolicies = guard.policiesFromProvidersPage(fullSolPage.providersHtml, { model: "openai/gpt-6.2-sol", providerSlug: "openai/zdr", exactSlug: true });
  assert.equal(zdrPolicies.length, 2, "only the single openai/zdr record (data_policy + provider_info.dataPolicy), not other OpenAI records");
  assert.ok(zdrPolicies.every((p) => p.retainsPrompts === false && p.safetyRetention === false));
  const fastPolicies = guard.policiesFromProvidersPage(fullSolPage.providersHtml, { model: "openai/gpt-6.2-sol", providerSlug: "openai/fast", exactSlug: true });
  assert.ok(fastPolicies.length === 2 && fastPolicies.every((p) => p.safetyRetention === true));
  const displayNameOnlyHtml = `<script>self.__next_f.push([1,"[${JSON.stringify({ model_variant_slug: "openai/gpt-6.2-sol", provider_name: "OpenAI", data_policy: policy() }).replace(/"/g, "\\\"")}]"])</script>`;
  assert.equal(guard.policiesFromProvidersPage(displayNameOnlyHtml, { model: "openai/gpt-6.2-sol", provider: "OpenAI", providerSlug: "openai/zdr", exactSlug: true }).length, 0);

  // 4. Public policy record alone NEVER counts as authenticated org access (both evaluateRoutePolicy and unauthenticated verifyRoutePolicy).
  const unauthDocs = {
    endpointsJson: documents("openai/gpt-6.2-sol", [host("OpenAI", "openai/zdr", policy(), undefined, ["openai_zdr_access"])]).endpointsJson,
    providersHtml: fullSolPage.providersHtml,
  };
  const publicOnlyEval = guard.evaluateRoutePolicy({
    ...unauthDocs,
    model: "openai/gpt-6.2-sol",
    mode: "pinned",
    hosts: ["openai/zdr"],
    requireZeroRetention: true,
    exactTag: true,
    requireOrgAccess: true,
    authenticatedEndpoints: false,
  });
  assert.deepEqual([publicOnlyEval.ok, publicOnlyEval.reason, publicOnlyEval.verifiedHosts], [false, "org-access-unverified", []]);

  // Configure Zenith against mocked Sol org routes on router mode to exercise route-inventory + route-policy-guard end-to-end.
  config.zenithTransport = "router";
  config.providerBaseUrls.paid = ROUTER_BASE;
  config.chatModels.zenith = "openai/gpt-6.2-sol";
  const sentChat = [];
  const chatFetch = async (_url, init) => {
    sentChat.push(JSON.parse(init.body));
    return Response.json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
  };

  // Missing org credentials: even if public fetch returns openai/zdr, missing key fails closed and sends 0 chat calls.
  config.zenithProviders = ["openai/zdr"];
  config.providerKeys.paid = "";
  const zenithEntry = guardedRoutes().find((r) => r.route === "zenith");
  assert.equal(zenithEntry.exactTag, true);
  assert.equal(zenithEntry.requireOrgAccess, true);
  const noKeyRes = await guard.verifyRoutePolicy({
    ...zenithEntry,
    fetchImpl: async (url) => (String(url).endsWith("/endpoints") ? Response.json(unauthDocs.endpointsJson) : new Response(fullSolPage.providersHtml)),
    log: { info() {}, warn() {} },
  });
  assert.deepEqual([noKeyRes.ok, noKeyRes.reason, noKeyRes.verifiedHosts], [false, "org-access-unverified", []]);
  assert.equal(routeAllowed("zenith"), false);
  assert.deepEqual(routeHostsToSend("zenith"), []);
  await assert.rejects(callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: chatFetch }), InferenceUnavailableError);
  assert.equal(sentChat.length, 0);

  // Authenticated org check returning 401/403 or omitting openai/zdr (only public endpoints returned) fails closed despite public HTML policy.
  config.providerKeys.paid = "test-org-key";
  for (const deniedFetch of [
    async (url) => (String(url).endsWith("/endpoints") ? new Response("{}", { status: 403 }) : new Response(fullSolPage.providersHtml)),
    async (url) => (String(url).endsWith("/endpoints")
      ? Response.json(documents("openai/gpt-6.2-sol", [host("OpenAI", "openai", policy({ safetyRetention: true })), host("Azure", "azure/us", policy({ safetyRetention: true }))]).endpointsJson)
      : new Response(fullSolPage.providersHtml)),
  ]) {
    const res = await guard.verifyRoutePolicy({ ...guardedRoutes().find((r) => r.route === "zenith"), fetchImpl: deniedFetch, log: { info() {}, warn() {} } });
    assert.equal(res.ok, false);
    assert.equal(routeAllowed("zenith"), false);
    assert.deepEqual(routeHostsToSend("zenith"), []);
  }

  // 5. Org approved ONLY for openai/zdr (+ safety-retaining OpenAI & Azure routes also present):
  // Auth header is sent ONLY on /endpoints (never on public /providers), sibling tags fail closed, safety-retaining fallbacks are refused.
  const authSeen = { endpoints: null, providers: null };
  const onlyZdrOrgEndpoints = documents("openai/gpt-6.2-sol", [
    host("OpenAI", "openai", policy({ retainsPrompts: true, retentionDays: 30, safetyRetention: true })),
    host("OpenAI", "openai/fast", policy({ safetyRetention: true })),
    host("OpenAI", "openai/zdr", policy(), undefined, ["openai_zdr_access"]),
    host("Azure", "azure", policy({ safetyRetention: true })),
    host("Azure", "azure/us", policy({ safetyRetention: true })),
  ]).endpointsJson;
  const orgFetch = async (url, init = {}) => {
    const href = String(url);
    if (href.endsWith("/endpoints")) {
      authSeen.endpoints = init.headers?.Authorization ?? null;
      return Response.json(onlyZdrOrgEndpoints);
    }
    authSeen.providers = init.headers?.Authorization ?? null;
    return new Response(fullSolPage.providersHtml);
  };

  // One approved tag (openai/zdr) cannot authorize sibling tags (openai/zdr/fast or openai/zdr/ultrafast).
  for (const sibling of ["openai/zdr/fast", "openai/zdr/ultrafast"]) {
    config.zenithProviders = [sibling];
    const siblingRes = await guard.verifyRoutePolicy({ ...guardedRoutes().find((r) => r.route === "zenith"), fetchImpl: orgFetch, log: { info() {}, warn() {} } });
    assert.deepEqual([siblingRes.ok, siblingRes.reason], [false, "provider-not-serving"], `${sibling} not authorized by openai/zdr`);
    assert.equal(routeAllowed("zenith"), false);
    assert.deepEqual(routeHostsToSend("zenith"), []);
  }

  // Regular OpenAI and Azure safety-retaining routes in config alongside openai/zdr are refused; only exact openai/zdr passes.
  config.zenithProviders = ["openai/zdr", "openai/fast", "openai", "azure", "azure/us"];
  const mixedRes = await guard.verifyRoutePolicy({ ...guardedRoutes().find((r) => r.route === "zenith"), fetchImpl: orgFetch, log: { info() {}, warn() {} } });
  assert.equal(authSeen.endpoints, "Bearer test-org-key");
  assert.equal(authSeen.providers, null, "org credential is never sent to public /providers page");
  assert.deepEqual([mixedRes.ok, mixedRes.verifiedHosts], [true, ["openai/zdr"]]);
  assert.deepEqual(routeHostsToSend("zenith"), ["openai/zdr"]);
  await callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: chatFetch });
  assert.equal(sentChat.at(-1).model, "openai/gpt-6.2-sol");
  assert.deepEqual(sentChat.at(-1).provider, { order: ["openai/zdr"], only: ["openai/zdr"], allow_fallbacks: false, data_collection: "deny" });

  // 6. Stale org evidence fails closed and sends zero outbound requests.
  const staleAt = Date.now() - guard.GUARD_MAX_AGE_MS - 1;
  await guard.verifyRoutePolicy({ ...guardedRoutes().find((r) => r.route === "zenith"), fetchImpl: orgFetch, log: { info() {}, warn() {} }, now: () => staleAt });
  assert.equal(guard.routePolicyState("zenith", { model: "openai/gpt-6.2-sol", hosts: config.zenithProviders, exactTag: true, requireOrgAccess: true }).reason, "stale");
  assert.equal(routeAllowed("zenith"), false);
  assert.deepEqual(routeHostsToSend("zenith"), []);
  const callsBeforeStale = sentChat.length;
  await assert.rejects(callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: chatFetch }), InferenceUnavailableError);
  assert.equal(sentChat.length, callsBeforeStale);
});

test("Lumen modes (default, paid-zdr, gateway, staged), Haiku bypass overrides, and separate picker identity", async (t) => {
  const prev = {
    lumen: config.chatModels.lumen,
    fallback1: config.chatModels.lumenFallback1,
    fallback2: config.chatModels.lumenFallback2,
    fallback3: config.chatModels.lumenFallback3,
    gatewayProvider: config.lumenGatewayProvider,
    primaryApproved: config.lumenPrimaryApproved,
    approvals: { ...config.lumenApprovals },
    keys: { ...config.providerKeys },
    bases: { ...config.providerBaseUrls },
  };
  t.after(() => {
    config.chatModels.lumen = prev.lumen;
    config.chatModels.lumenFallback1 = prev.fallback1;
    config.chatModels.lumenFallback2 = prev.fallback2;
    config.chatModels.lumenFallback3 = prev.fallback3;
    config.lumenGatewayProvider = prev.gatewayProvider;
    config.lumenPrimaryApproved = prev.primaryApproved;
    config.lumenApprovals = prev.approvals;
    Object.assign(config.providerKeys, prev.keys);
    Object.assign(config.providerBaseUrls, prev.bases);
  });

  config.providerBaseUrls.paid = ROUTER_BASE;
  config.providerKeys.paid = "test-openrouter-key";
  config.providerKeys.primaryFree = "test-primary-key";
  config.providerBaseUrls.primaryFree = "https://primary.test/v1";
  config.chatModels.lumen = "fixture/lumen-primary";
  config.chatModels.lumenFallback1 = "fixture/lumen-gateway:free";
  config.lumenPrimaryApproved = true;
  config.lumenApprovals.gateway = { approved: true, model: "fixture/lumen-gateway:free" };

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return Response.json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 4, completion_tokens: 2 } });
  };

  // 1. Default (unset CHAT_LUMEN_ROUTE) and explicit paid-zdr route to anthropic/claude-haiku-5.5.
  for (const routeMode of [lumenChatRouteFrom({}), lumenChatRouteFrom({ CHAT_LUMEN_ROUTE: "paid-zdr" })]) {
    assert.equal(routeMode, "paid-zdr");
    config.lumenChatRoute = routeMode;
    config.lumenPaidZdrModel = ANTHROPIC_HAIKU_ZDR_ROUTE.model;
    config.lumenPaidZdrProviders = [...ANTHROPIC_HAIKU_ZDR_ROUTE.hosts];
    assert.equal((await verifyRoute("lumen", documents("anthropic/claude-haiku-5.5", [host("Google", "google-vertex/global", policy()), host("Amazon Bedrock", "amazon-bedrock", policy())]))).ok, true);
    await callModelWithFallback("lumen", [{ role: "user", content: "hi" }], undefined, { fetchImpl });
    assert.equal(calls.at(-1).body.model, "anthropic/claude-haiku-5.5");
    assert.deepEqual(calls.at(-1).body.provider.only, ["google-vertex/global", "amazon-bedrock"]);
  }

  // 2. Override flag CHAT_MODEL_LUMEN_PAID_ZDR bypasses Haiku 5.5 in paid-zdr mode.
  config.lumenPaidZdrModel = "override/custom-model";
  assert.equal((await verifyRoute("lumen", documents("override/custom-model", [host("Google", "google-vertex/global", policy())]))).ok, true);
  await callModelWithFallback("lumen", [{ role: "user", content: "hi" }], undefined, { fetchImpl });
  assert.equal(calls.at(-1).body.model, "override/custom-model");

  // 3. Gateway mode (CHAT_LUMEN_ROUTE=gateway) bypasses Haiku 5.5 to free gateway model.
  config.lumenChatRoute = lumenChatRouteFrom({ CHAT_LUMEN_ROUTE: "gateway" });
  config.lumenGatewayProvider = "Google AI Studio";
  assert.equal((await verifyRoute("lumen", documents("fixture/lumen-gateway:free", [host("Google AI Studio", "google-ai-studio", policy(), { prompt: "0", completion: "0" })]))).ok, true);
  await callModelWithFallback("lumen", [{ role: "user", content: "hi" }], undefined, { fetchImpl });
  assert.equal(calls.at(-1).body.model, "fixture/lumen-gateway:free");

  // 4. Staged mode (CHAT_LUMEN_ROUTE=staged) bypasses Haiku 5.5 to the 4-stage chain.
  config.lumenChatRoute = lumenChatRouteFrom({ CHAT_LUMEN_ROUTE: "staged" });
  const stagedChain = getModelConfig("lumen").chain;
  assert.equal(stagedChain.length, 4);
  assert.deepEqual(stagedChain.map((e) => e.provider), ["primaryFree", "gatewayFree", "secondaryFree", "reserveFree"]);
  await callModelWithFallback("lumen", [{ role: "user", content: "hi" }], undefined, { fetchImpl });
  assert.equal(calls.at(-1).body.model, "fixture/lumen-primary");

  // Picker separation: Lumen and catalog Haiku 5.5 are separate with zero copy linking them.
  const lumenHouse = HOUSE_MODELS.find((m) => m.id === "lumen");
  const catalogHaiku = THIRD_PARTY_MODELS.find((m) => m.id === "claude-haiku-5.5");
  assert.equal(lumenHouse.name, "Lumen");
  assert.equal(catalogHaiku.name, "Haiku 5.5");
  assert.doesNotMatch(`${lumenHouse.name} ${lumenHouse.description}`, /haiku|anthropic|claude/i);
  assert.doesNotMatch(`${catalogHaiku.name} ${catalogHaiku.description}`, /lumen/i);

  // Haiku, Sonnet, Opus fail closed (unlisted + 0 calls) when hosts fail strict ZDR or router base is invalid.
  config.providerBaseUrls.paid = "https://not-openrouter.example/v1";
  guard.resetRoutePolicyStateForTests();
  const callsBeforeFail = calls.length;
  for (const id of ["claude-haiku-5.5", "claude-sonnet-5.6", "claude-opus-5.5"]) {
    assert.equal(marketplaceListing(id).listed, false, `${id} unlisted on non-router base`);
    await assert.rejects(callModelWithFallback(id, [{ role: "user", content: "hi" }], undefined, { fetchImpl }), InferenceUnavailableError);
  }
  assert.equal(calls.length, callsBeforeFail, "Haiku/Sonnet/Opus send 0 outbound calls without eligible route");
});

test("Zenith google/gemini-4-neon requires explicit strict-ZDR tag and proof; missing, stale, generic, and retaining routes make 0 calls", async (t) => {
  const prevModel = config.chatModels.zenith;
  const prevHosts = config.zenithProviders;
  const prevPaidBase = config.providerBaseUrls.paid;
  const prevPaidKey = config.providerKeys.paid;
  t.after(() => {
    config.chatModels.zenith = prevModel;
    config.zenithProviders = prevHosts;
    config.providerBaseUrls.paid = prevPaidBase;
    config.providerKeys.paid = prevPaidKey;
    guard.resetRoutePolicyStateForTests();
  });

  config.zenithTransport = "router";
  config.providerBaseUrls.paid = ROUTER_BASE;
  config.providerKeys.paid = "test-openrouter-key";
  config.chatModels.zenith = "google/gemini-4-neon";
  config.zenithProviders = [...ZENITH_DEFAULT_PROVIDERS];

  const sent = [];
  const chatFetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return Response.json({ choices: [{ message: { content: "OK" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
  };

  // 1. Missing configured tag (default empty): shows clear unavailable reason and sends 0 outbound calls.
  assert.deepEqual(zenithRouteState(), {
    model: "google/gemini-4-neon",
    hosts: [],
    configured: false,
    approved: false,
    reason: "missing-endpoint-tag",
  });
  assert.equal(inferencePolicyReport().zenithAvailable, false);
  assert.deepEqual(inferencePolicyReport().zenithRoute, { configured: false, approved: false, reason: "missing-endpoint-tag" });
  assert.equal(routeInventoryReport().routes.find((r) => r.route === "zenith").verification, "not-configured");
  assert.equal(routeAllowed("zenith"), false);
  assert.deepEqual(routeHostsToSend("zenith"), []);
  const guardMissing = await verifyRoute("zenith", documents("google/gemini-4-neon", [host("Google", "google-vertex/global", policy({ safetyRetention: true }))]));
  assert.deepEqual([guardMissing.ok, guardMissing.reason, guardMissing.verifiedHosts], [false, "not-configured", []]);
  await assert.rejects(
    callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: chatFetch }),
    (err) => err instanceof InferenceUnavailableError && err.unavailableReason === "missing-endpoint-tag",
  );
  assert.equal(sent.length, 0);

  // 2. Tag configured without live guard proof yet: clearly reports policy-unverified and makes 0 calls.
  config.zenithProviders = ["google-vertex/workspace-zdr"];
  guard.resetRoutePolicyStateForTests();
  assert.deepEqual(zenithRouteState(), {
    model: "google/gemini-4-neon",
    hosts: ["google-vertex/workspace-zdr"],
    configured: true,
    approved: false,
    reason: "policy-unverified",
  });
  assert.equal(inferencePolicyReport().zenithAvailable, false);
  await assert.rejects(
    callModelStreaming("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: chatFetch }),
    (err) => err instanceof InferenceUnavailableError && err.unavailableReason === "policy-unverified",
  );
  assert.equal(sent.length, 0);

  // 3. Generic Google pins, 55-day AI Studio endpoints, and Safety-Retention Vertex endpoints are all refused with 0 calls.
  const neonPublicDocs = documents("google/gemini-4-neon", [
    host("Google AI Studio", "google-ai-studio", policy({ retainsPrompts: true, retentionDays: 55 })),
    host("Google AI Studio", "google-ai-studio/flex", policy({ retainsPrompts: true, retentionDays: 55 })),
    host("Google AI Studio", "google-ai-studio/priority", policy({ retainsPrompts: true, retentionDays: 55 })),
    host("Google", "google-vertex/global", policy({ safetyRetention: true })),
    host("Google", "google-vertex/global/priority", policy({ safetyRetention: true })),
    host("Google", "google-vertex/us", policy({ safetyRetention: true })),
    host("Google", "google-vertex/eu", policy({ safetyRetention: true })),
  ]);
  for (const [badPin, expectedReason] of [
    ["google", "provider-not-serving"],
    ["Google", "provider-not-serving"],
    ["google-vertex", "provider-not-serving"],
    ["Google AI Studio", "provider-not-serving"],
    ["google-ai-studio", "retention-not-zero"],
    ["google-ai-studio/flex", "retention-not-zero"],
    ["google-ai-studio/priority", "retention-not-zero"],
    ["google-vertex/global", "retention-not-zero"],
    ["google-vertex/global/priority", "retention-not-zero"],
    ["google-vertex/us", "retention-not-zero"],
    ["google-vertex/eu", "retention-not-zero"],
  ]) {
    config.zenithProviders = [badPin];
    const verdict = await verifyRoute("zenith", neonPublicDocs);
    assert.deepEqual([verdict.ok, verdict.reason, verdict.verifiedHosts], [false, expectedReason, []], badPin);
    assert.equal(zenithRouteState().approved, false);
    assert.equal(zenithRouteState().reason, expectedReason);
    await assert.rejects(callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: chatFetch }), InferenceUnavailableError);
  }
  // Endpoint-level safety_retention: true in /endpoints JSON must also fail closed even if HTML claims safetyRetention: false.
  const endpointSafetyDocs = documents("google/gemini-4-neon", [host("Google", "google-vertex/workspace-zdr", policy())]);
  endpointSafetyDocs.endpointsJson.data.endpoints[0].safety_retention = true;
  config.zenithProviders = ["google-vertex/workspace-zdr"];
  assert.deepEqual((await verifyRoute("zenith", endpointSafetyDocs)).reason, "retention-not-zero");
  assert.equal(sent.length, 0);

  // 4. Positive fixture for private Neon: exact private tag appears ONLY in the authenticated workspace /endpoints response,
  // never in public /providers HTML. Because OpenRouter's real /endpoints PublicEndpoint schema does not carry training,
  // retainsPrompts, canPublish, or safetyRetention, and the guard never invents an API field or reuses another Google tag's
  // policy, Zenith stays unavailable and reports the exact missing policy flags with 0 outbound inference calls.
  const neonPublicCatalog = documents("google/gemini-4-neon", [
    host("Google AI Studio", "google-ai-studio", policy({ retainsPrompts: true, retentionDays: 55 })),
    host("Google", "google-vertex/global", policy({ safetyRetention: true })),
    host("Google", "google-vertex/public-other", policy()),
  ]);
  const neonWorkspaceDocs = {
    endpointsJson: {
      data: {
        id: "google/gemini-4-neon",
        architecture: { input_modalities: ["text", "image", "file"] },
        endpoints: [
          {
            name: "Google | google/gemini-4-neon",
            model_id: "google/gemini-4-neon",
            provider_name: "Google",
            tag: "google-vertex/workspace-zdr",
            pricing: { prompt: "0.000001", completion: "0.000005" },
            context_length: 1_000_000,
            max_completion_tokens: 65536,
            supported_parameters: ["tools", "reasoning"],
            status: 0,
          },
          ...neonPublicCatalog.endpointsJson.data.endpoints,
        ],
      },
    },
    providersHtml: neonPublicCatalog.providersHtml,
  };
  assert.equal(neonWorkspaceDocs.providersHtml.includes("workspace-zdr"), false, "private tag never appears in public /providers HTML");

  // Even if someone tried putting an invented data_policy on /endpoints JSON, the guard ignores un-documented fields and refuses.
  const inventedEndpointDocs = structuredClone(neonWorkspaceDocs);
  inventedEndpointDocs.endpointsJson.data.endpoints[0].data_policy = policy();
  config.zenithProviders = ["google-vertex/workspace-zdr"];
  const inventedRes = await verifyRoute("zenith", inventedEndpointDocs);
  assert.deepEqual([inventedRes.ok, inventedRes.reason, inventedRes.verifiedHosts], [false, "policy-not-found", []]);
  assert.deepEqual(inventedRes.evidence.missingPolicyFlags, ["retainsPrompts", "safetyRetention", "training", "canPublish"]);

  // Real authenticated workspace response for private tag + exact model: fails closed with exact missing flags, never reuses google-vertex/public-other.
  let workspaceAuthHeader = null;
  let publicHtmlAuthHeader = null;
  config.zenithProviders = ["google-vertex/workspace-zdr", "google-vertex/global", "google-ai-studio"];
  const workspaceMultiRes = await guard.verifyRoutePolicy({
    ...guardedRoutes().find((r) => r.route === "zenith"),
    fetchImpl: async (url, init = {}) => {
      if (String(url).endsWith("/endpoints")) {
        workspaceAuthHeader = init.headers?.Authorization ?? null;
        return Response.json(neonWorkspaceDocs.endpointsJson);
      }
      publicHtmlAuthHeader = init.headers?.Authorization ?? null;
      return new Response(neonWorkspaceDocs.providersHtml);
    },
    log: { info() {}, warn() {} },
  });
  assert.equal(workspaceAuthHeader, `Bearer ${config.providerKeys.paid}`);
  assert.equal(publicHtmlAuthHeader, null);
  assert.deepEqual([workspaceMultiRes.ok, workspaceMultiRes.reason, workspaceMultiRes.verifiedHosts], [false, "no-compliant-host", []]);

  config.zenithProviders = ["google-vertex/workspace-zdr"];
  const workspaceSingleRes = await guard.verifyRoutePolicy({
    ...guardedRoutes().find((r) => r.route === "zenith"),
    fetchImpl: async (url) => (String(url).endsWith("/endpoints") ? Response.json(neonWorkspaceDocs.endpointsJson) : new Response(neonWorkspaceDocs.providersHtml)),
    log: { info() {}, warn() {} },
  });
  assert.deepEqual([workspaceSingleRes.ok, workspaceSingleRes.reason, workspaceSingleRes.verifiedHosts], [false, "policy-not-found", []]);
  assert.deepEqual(workspaceSingleRes.evidence.missingPolicyFlags, ["retainsPrompts", "safetyRetention", "training", "canPublish"]);
  assert.match(workspaceSingleRes.evidence.missingEvidence, /google\/gemini-4-neon.*google-vertex\/workspace-zdr/);
  const stateAfterMissing = zenithRouteState();
  assert.equal(stateAfterMissing.model, "google/gemini-4-neon");
  assert.deepEqual(stateAfterMissing.hosts, ["google-vertex/workspace-zdr"]);
  assert.equal(stateAfterMissing.configured, true);
  assert.equal(stateAfterMissing.approved, false);
  assert.equal(stateAfterMissing.reason, "policy-not-found");
  assert.deepEqual(stateAfterMissing.missingPolicyFlags, ["retainsPrompts", "safetyRetention", "training", "canPublish"]);
  assert.equal(inferencePolicyReport().zenithAvailable, false);
  assert.deepEqual(inferencePolicyReport().zenithRoute, {
    configured: true,
    approved: false,
    reason: "policy-not-found",
    missingPolicyFlags: ["retainsPrompts", "safetyRetention", "training", "canPublish"],
  });
  assert.equal(routeAllowed("zenith"), false);
  assert.deepEqual(routeHostsToSend("zenith"), []);
  await assert.rejects(
    callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: chatFetch }),
    (err) => err instanceof InferenceUnavailableError && err.unavailableReason === "policy-not-found",
  );
  assert.equal(sent.length, 0, "unprovable private Neon route makes 0 outbound inference calls and no fallback");

  // Unstated individual flags (canPublish, training, retainsPrompts, safetyRetention) each fail closed under requireZeroRetention.
  for (const [omittedFlag, expectedReason] of [
    ["canPublish", "publishes-prompts"],
    ["training", "training-not-false"],
    ["retainsPrompts", "retention-not-zero"],
    ["safetyRetention", "retention-not-zero"],
  ]) {
    const partialPolicy = policy();
    delete partialPolicy[omittedFlag];
    const partialDocs = documents("google/gemini-4-neon", [host("Google", "google-vertex/workspace-zdr", partialPolicy)]);
    const partialRes = await verifyRoute("zenith", partialDocs);
    assert.deepEqual([partialRes.ok, partialRes.reason], [false, expectedReason], `missing ${omittedFlag}`);
  }
  assert.equal(sent.length, 0);

  // 5. Stale org-scoped verification also fails closed with reason "stale" and sends 0 outbound calls.
  guard.resetRoutePolicyStateForTests("zenith", {
    status: "verified",
    reason: "verified",
    model: "google/gemini-4-neon",
    hosts: "google-vertex/workspace-zdr",
    exactTag: true,
    requireOrgAccess: true,
    authenticated: true,
    checkedAt: Date.now() - guard.GUARD_MAX_AGE_MS - 1,
    verifiedHosts: ["google-vertex/workspace-zdr"],
    allowedHosts: ["Google"],
    positiveEvidence: false,
  });
  assert.equal(zenithRouteState().approved, false);
  assert.equal(zenithRouteState().reason, "stale");
  assert.equal(inferencePolicyReport().zenithAvailable, false);
  assert.equal(routeAllowed("zenith"), false);
  assert.deepEqual(routeHostsToSend("zenith"), []);
  await assert.rejects(
    callModelStreaming("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: chatFetch }),
    (err) => err instanceof InferenceUnavailableError && err.unavailableReason === "stale",
  );
  assert.equal(sent.length, 0, "stale verification makes 0 calls");
});

test("private Neon requires authenticated org evidence automatically (no optional flag) and picker reports Zenith unavailability safely", async (t) => {
  const prev = {
    zenith: config.chatModels.zenith,
    zenithProviders: config.zenithProviders,
    paidBase: config.providerBaseUrls.paid,
    paidKey: config.providerKeys.paid,
  };
  t.after(() => {
    config.chatModels.zenith = prev.zenith;
    config.zenithProviders = prev.zenithProviders;
    config.providerBaseUrls.paid = prev.paidBase;
    config.providerKeys.paid = prev.paidKey;
    guard.resetRoutePolicyStateForTests();
  });

  assert.equal("zenithRequireOrgAccess" in config, false, "optional zenithRequireOrgAccess flag is removed");

  config.zenithTransport = "router";
  config.providerBaseUrls.paid = ROUTER_BASE;
  config.chatModels.zenith = "google/gemini-4-neon";
  config.zenithProviders = [];
  config.providerKeys.paid = "test-org-key";
  guard.resetRoutePolicyStateForTests();

  const missingTag = buildPickerLineup({ plan: "max", marketplaceEnabled: false }).house.find((m) => m.id === "zenith");
  assert.deepEqual(
    [missingTag.id, missingTag.allowed, missingTag.available, missingTag.unavailableCopy],
    ["zenith", true, false, "Unavailable until a strict zero-data-retention endpoint tag is configured."],
  );
  assert.doesNotMatch(JSON.stringify(missingTag), /\b(?:google|gemini|neon|vertex|openrouter|openai|sol|mistral)\b/i);

  // Configuring a Neon tag automatically requires authenticated org endpoint evidence (no flag required).
  config.zenithProviders = ["google-vertex/workspace-zdr"];
  const inventoryEntry = routeInventory().find((r) => r.route === "zenith");
  const guardedEntry = guardedRoutes().find((r) => r.route === "zenith");
  assert.equal(inventoryEntry.requireOrgAccess, true);
  assert.equal(guardedEntry.requireOrgAccess, true);

  // Positive fixture: private tag exists ONLY in authenticated /endpoints response, never in public /providers HTML.
  const publicHtmlOnly = documents("google/gemini-4-neon", [host("Google", "google-vertex/global", policy({ safetyRetention: true }))]);
  const workspaceDocs = {
    endpointsJson: {
      data: {
        id: "google/gemini-4-neon",
        architecture: { input_modalities: ["text", "image", "file"] },
        endpoints: [
          {
            name: "Google | google/gemini-4-neon",
            model_id: "google/gemini-4-neon",
            provider_name: "Google",
            tag: "google-vertex/workspace-zdr",
            pricing: { prompt: "0.000001", completion: "0.000005" },
            context_length: 1_000_000,
            max_completion_tokens: 65536,
            supported_parameters: ["tools", "reasoning"],
            status: 0,
          },
          ...publicHtmlOnly.endpointsJson.data.endpoints,
        ],
      },
    },
    providersHtml: publicHtmlOnly.providersHtml,
  };
  assert.equal(workspaceDocs.providersHtml.includes("workspace-zdr"), false);

  config.providerKeys.paid = "";
  const unauthRes = await guard.verifyRoutePolicy({
    ...guardedEntry,
    fetchImpl: async (url) => (String(url).endsWith("/endpoints") ? Response.json(workspaceDocs.endpointsJson) : new Response(workspaceDocs.providersHtml)),
    log: { info() {}, warn() {} },
  });
  assert.deepEqual([unauthRes.ok, unauthRes.reason, routeAllowed("zenith")], [false, "org-access-unverified", false]);
  const orgMissingPicker = buildPickerLineup({ plan: "max", marketplaceEnabled: false }).house.find((m) => m.id === "zenith");
  assert.equal(orgMissingPicker.available, false);
  assert.equal(orgMissingPicker.unavailableCopy, "Unavailable until credentials and zero-data-retention approval are verified for this endpoint.");

  // Even when a paid key is configured, an unauthenticated state (authenticated: false) stays closed as org-access-unverified.
  config.providerKeys.paid = "test-org-key";
  guard.resetRoutePolicyStateForTests("zenith", {
    status: "verified",
    reason: "verified",
    model: "google/gemini-4-neon",
    hosts: config.zenithProviders.join("|"),
    exactTag: true,
    requireOrgAccess: true,
    authenticated: false,
    checkedAt: Date.now(),
    verifiedHosts: ["google-vertex/workspace-zdr"],
    allowedHosts: ["google-vertex/workspace-zdr"],
    positiveEvidence: false,
  });
  const unauthStatePicker = buildPickerLineup({ plan: "max", marketplaceEnabled: false }).house.find((m) => m.id === "zenith");
  assert.equal(unauthStatePicker.available, false);
  assert.equal(unauthStatePicker.unavailableCopy, "Unavailable until org endpoint access is verified for strict zero-data-retention.");

  // With authenticated org credentials, exact private Neon tag in /endpoints has no documented policy flags in /providers HTML,
  // so Zenith stays unavailable and picker explains the missing documented flags without leaking upstream identifiers.
  config.providerKeys.paid = "test-org-key";
  let authHeaderSeen = null;
  const authRes = await guard.verifyRoutePolicy({
    ...guardedRoutes().find((r) => r.route === "zenith"),
    fetchImpl: async (url, init = {}) => {
      if (String(url).endsWith("/endpoints")) {
        authHeaderSeen = init.headers?.Authorization ?? null;
        return Response.json(workspaceDocs.endpointsJson);
      }
      return new Response(workspaceDocs.providersHtml);
    },
    log: { info() {}, warn() {} },
  });
  assert.equal(authHeaderSeen, "Bearer test-org-key");
  assert.deepEqual([authRes.ok, authRes.reason, authRes.verifiedHosts, routeAllowed("zenith")], [false, "policy-not-found", [], false]);
  assert.deepEqual(authRes.evidence.missingPolicyFlags, ["retainsPrompts", "safetyRetention", "training", "canPublish"]);
  const unverifiedSchemaPicker = buildPickerLineup({ plan: "max", marketplaceEnabled: false }).house.find((m) => m.id === "zenith");
  assert.deepEqual(
    [unverifiedSchemaPicker.allowed, unverifiedSchemaPicker.available, unverifiedSchemaPicker.unavailableCopy],
    [true, false, "Unavailable until documented zero-retention, non-training, and non-publication flags are verified for this endpoint."],
  );
  assert.doesNotMatch(JSON.stringify(unverifiedSchemaPicker), /\b(?:google|gemini|neon|vertex|openrouter|openai|sol|mistral)\b/i);
});

test("Zenith defaults to direct OpenAI gpt-6.2-sol Responses integration with store:false, no background persistence, no fallback, and fail-closed project ZDR gate", async () => {
  config.zenithTransport = "direct";
  config.chatModels.zenith = ZENITH_DEFAULT_MODEL;
  config.zenithDirectZdrVerified = false;
  config.providerBaseUrls.study = "https://api.openai.com/v1";
  config.providerKeys.study = "sk-direct-test-key";
  config.vesperDataPolicyVerified = true; // default 30-day OpenAI attestation MUST NOT satisfy Zenith ZDR gate

  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return Response.json({
      id: "resp_test_sol",
      model: "gpt-6.2-sol",
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: "Verified reply." }] }],
      usage: { input_tokens: 10, output_tokens: 4 },
    });
  };

  // 1. Fail closed by default: store:false + vesperDataPolicyVerified alone never grant ZDR; 0 outbound calls and 0 fallback.
  assert.deepEqual(zenithRouteState(), {
    model: "gpt-6.2-sol",
    hosts: ["direct"],
    configured: true,
    approved: false,
    reason: "openai-project-zdr-unverified",
    missingPolicyFlags: ["zdr", "dataSharingOff"],
    missingEvidence: "exact project ZDR approval and data-sharing opt-out not verified for direct gpt-6.2-sol (store:false alone is not ZDR)",
  });
  assert.equal(routeAllowed("zenith"), false);
  assert.equal(inferencePolicyReport().zenithAvailable, false);
  assert.deepEqual(inferencePolicyReport().zenithRoute, {
    configured: true,
    approved: false,
    reason: "openai-project-zdr-unverified",
    missingPolicyFlags: ["zdr", "dataSharingOff"],
  });
  const unverifiedPicker = buildPickerLineup({ plan: "max", marketplaceEnabled: false }).house.find((m) => m.id === "zenith");
  assert.deepEqual([unverifiedPicker.available, unverifiedPicker.unavailableCopy], [
    false,
    "Unavailable until zero-data-retention and data-sharing opt-out are verified for this deployment.",
  ]);
  assert.doesNotMatch(JSON.stringify(unverifiedPicker), /\b(?:openai|gpt-?6|sol|openrouter|gemini|google)\b/i);

  await assert.rejects(
    callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl }),
    (err) => err instanceof InferenceUnavailableError && err.unavailableReason === "openai-project-zdr-unverified",
  );
  await assert.rejects(
    callModelStreaming("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl }),
    (err) => err instanceof InferenceUnavailableError && err.unavailableReason === "openai-project-zdr-unverified",
  );
  assert.equal(sent.length, 0, "unverified OpenAI project ZDR sends 0 calls and no fallback");

  // 2. Missing direct credential or router base also fails closed with 0 calls.
  config.zenithDirectZdrVerified = true;
  config.providerKeys.study = "";
  assert.equal(zenithRouteState().reason, "missing-direct-credential");
  assert.equal(routeAllowed("zenith"), false);
  await assert.rejects(callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl }), InferenceUnavailableError);
  config.providerKeys.study = "sk-direct-test-key";
  config.providerBaseUrls.study = ROUTER_BASE;
  assert.equal(zenithRouteState().reason, "direct-base-not-direct");
  assert.equal(routeAllowed("zenith"), false);
  await assert.rejects(callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl }), InferenceUnavailableError);
  assert.equal(sent.length, 0);

  // 3. When exact OpenAI project ZDR is verified, Zenith sends a single direct OpenAI Responses request:
  //    store: false, no background persistence, no previous_response_id, and zero fallback.
  config.providerBaseUrls.study = "https://api.openai.com/v1";
  const cfgEntry = getModelConfig("zenith");
  assert.equal(cfgEntry.chain.length, 1, "single route, no fallback chain");
  assert.deepEqual(
    [cfgEntry.chain[0].provider, cfgEntry.chain[0].connection, cfgEntry.chain[0].transport, cfgEntry.chain[0].api, cfgEntry.chain[0].store, cfgEntry.chain[0].model],
    ["direct", "study", "direct", "responses", false, "gpt-6.2-sol"],
  );
  assert.equal(zenithRouteState().approved, true);
  assert.equal(routeAllowed("zenith"), true);
  assert.equal(inferencePolicyReport().zenithAvailable, true);
  assert.equal(buildPickerLineup({ plan: "max", marketplaceEnabled: false }).house.find((m) => m.id === "zenith").available, true);

  await callModelWithFallback("zenith", [{ role: "user", content: "Verify ZDR payload." }], undefined, { fetchImpl, reasoning: "max" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://api.openai.com/v1/responses");
  assert.equal(sent[0].body.model, "gpt-6.2-sol");
  assert.equal(sent[0].body.store, false);
  assert.equal("background" in sent[0].body, false);
  assert.equal("previous_response_id" in sent[0].body, false);
  assert.equal("provider" in sent[0].body, false);
  assert.deepEqual(sent[0].body.include, ["reasoning.encrypted_content"]);
  assert.deepEqual(sent[0].body.reasoning, { effort: "max" });

  // Direct failure never falls back to another provider/tier.
  const failFetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ error: { message: "Upstream busy" } }), { status: 503 });
  };
  await assert.rejects(callModelWithFallback("zenith", [{ role: "user", content: "hi" }], undefined, { fetchImpl: failFetch, maxRetries: 0 }), InferenceUnavailableError);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].url, "https://api.openai.com/v1/responses");
});

test("Claude Sonnet 5.6 replaces Sonnet 5.5: a stored 5.5 runs as 5.6, thinking is never turned off, and old replies keep their name", () => {
  assert.equal(normalizeModelKey("claude-sonnet-5.5"), "claude-sonnet-5.6");
  assert.equal(marketplaceCandidate("claude-sonnet-5.5")?.model, "anthropic/claude-sonnet-5.6");
  assert.equal(MARKETPLACE_ROUTES["claude-sonnet-5.5"], undefined, "no route to the replaced id");
  assert.deepEqual(thirdPartyReplacement("claude-sonnet-5.5"), { from: "claude-sonnet-5.5", to: "claude-sonnet-5.6", fromName: "Sonnet 5.5", toName: "Sonnet 5.6" });
  assert.equal(thirdPartyMinPlan("claude-sonnet-5.5"), "pro", "no one on Pro loses the model they chose");
  for (const level of ["low", "medium", "high", "xhigh", "max"]) assert.equal(inheritedThinkingLevel("claude-sonnet-5.5", level), level);
  assert.equal(inheritedThinkingLevel("claude-sonnet-5.5", "none"), "low", "5.6 refuses thinking off: its lightest level");
  assert.deepEqual(resolveMarketplaceThinking("claude-sonnet-5.6", "none"), { level: "low", valid: true }, "an older client's exact \"none\"");
  assert.deepEqual(reasoningParameter("anthropic/claude-sonnet-5.6", false), { effort: "low", exclude: true }, "an internal step that must not think");
});

test("Opus stays at 5.5: Opus 5.6 keeps prompts for 30 days, so it has no route and fails the guard", () => {
  assert.equal(THIRD_PARTY_MODELS.some((m) => m.id === "claude-opus-5.6"), false);
  assert.equal(Object.values(MARKETPLACE_ROUTES).some((route) => route.model === "anthropic/claude-opus-5.6"), false);
  const result = guard.evaluateRoutePolicy({
    ...documents("anthropic/claude-opus-5.6", [host("Google", "google-vertex/global", policy({ retainsPrompts: true, retentionDays: 30 }))]),
    model: "anthropic/claude-opus-5.6", mode: "pinned", hosts: ["google-vertex/global", "amazon-bedrock"], requireZeroRetention: true,
  });
  assert.deepEqual([result.ok, result.reason], [false, "retention-not-zero"]);
});
