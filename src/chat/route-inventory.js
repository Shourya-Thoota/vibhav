/**
 * Every model route that can receive a person's text, what it sends to, and how strictly the shared policy guard (route-policy-guard.js)
 * holds it. Logged once at boot as "route_inventory" (route, model id, host name only, verification, decision): never keys or full URLs.
 *
 * Gates:
 *   - "strict": closed until the guard has verified it, and while the result is stale. For routes nothing else protects: Lumen (no
 *     data_collection flag, so the guard's training:false check is the protection) and the auto classifier (a free model the router may
 *     place on any host, with the account allowing free hosts that train).
 *   - "evidence": open unless the guard finds positive evidence that no compliant host exists: every host it examined is ruled out by
 *     its published policy (it trains, publishes prompts, or, where deny applies, retains them). For routes the router already protects per request: data_collection: deny (Nova, Nebula, Vulcan) or
 *     the account's exclusion of paid hosts that train (image generation). A failed fetch of the undocumented policy page does not take
 *     them down; it is logged as unverified.
 * A route that is direct by design (Vulcan and Study direct, GPT-6 and Gemini 4 direct, memory extraction, search intent)
 * has no structured policy to read: it is logged "not-machine-verifiable" and left as it is, covered by the provider's documented terms.
 * A route that expects the router (expectsRouter) is different: its privacy rests on the router's policy check and provider block, so
 * when its base URL is not the router it is closed (fail closed, 2026-12-02): routeAllowed is false, routeHostsToSend is [], the boot
 * line reports verification "base-not-router", and one error-level line names the routes. Nothing is sent. There is no override.
 */
import { ANTHROPIC_HAIKU_ZDR_ROUTE, config } from "../config.js";
import { routePolicyState, setRouterApiKeyResolver } from "./route-policy-guard.js";
import { DIRECT_MARKETPLACE_CANDIDATES, MARKETPLACE_ROUTES, ROUTER_MARKETPLACE_CANDIDATES, marketplaceRoute } from "../models/marketplace.js";

setRouterApiKeyResolver(() => config.providerKeys?.paid);

const ROUTER_HOST = /(^|\.)openrouter\.ai$/i;
// The auto classifier (src/chat/auto-classifier.js) sends the first 500 characters of a prompt. Its model until 2026-12-02,
// google/gemini-2.5-flash:free, was retired (no endpoints on the router), so every "auto" request fell back to the local analysis.
// Now a small, cheap instruct model (no reasoning, so a 25-token JSON reply fits), pinned to hosts that neither train on nor retain
// prompts, held to the same zero-retention guard as Zenith and Lumen's paid route. Checked live on 2026-12-02: all four of its router
// hosts passed that check; deepinfra/fp8 is the cheapest ($0.02/$0.04 per million tokens), groq the second pin.
export const AUTO_CLASSIFIER_MODEL = "meta-llama/llama-3.1-8b-instruct";
export const AUTO_CLASSIFIER_HOSTS = Object.freeze(["deepinfra/fp8", "groq"]);

// VibhavGPT Aura's engine and the longest prompt retention its route accepts (and the privacy policy states).
export const AURA_IMAGE_ENGINE = "x-ai/grok-imagine-image-2.0";
export const AURA_MAX_RETENTION_DAYS = 30;

export function hostOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase(); } catch { return null; }
}
const isRouter = (url) => ROUTER_HOST.test(hostOf(url) ?? "");
const freeModel = (model) => /:free$/i.test(String(model ?? ""));
const isOrgGatedZdrRoute = (model, hosts) => {
  const normalizedModel = String(model ?? "").trim();
  const hasHosts = Array.isArray(hosts) && hosts.length > 0;
  if (/^google\/gemini-4-neon$/i.test(normalizedModel) && hasHosts) return true;
  return (
    /^openai\//i.test(normalizedModel) &&
    hasHosts &&
    hosts.some((host) => /^openai\/zdr(\/|$)/i.test(String(host ?? "").trim()))
  );
};

/** The routes as configured now. Only routes with a model configured are listed. */
export function routeInventory(cfg = config) {
  const paid = cfg.providerBaseUrls.paid;
  const primary = cfg.providerBaseUrls.primaryFree;
  const vesperDirect = (cfg.vesperTransport || "router") === "direct";
  const zenithDirect = (cfg.zenithTransport || "direct") === "direct";
  const haikuSharedRoute = MARKETPLACE_ROUTES["claude-haiku-5.5"] ?? ANTHROPIC_HAIKU_ZDR_ROUTE;
  const zenithHosts = cfg.zenithProviders ?? [];
  const zenithRequiresOrgAccess = isOrgGatedZdrRoute(cfg.chatModels.zenith, zenithHosts);
  const routes = [
    cfg.lumenChatRoute === "paid-zdr"
      // Paid zero-retention hosts (shares route definition with Haiku 5.5): pinned, strict ZDR, closed until verified.
      ? { route: "lumen", tier: "Lumen", model: cfg.lumenPaidZdrModel || haikuSharedRoute.model, base: paid, expectsRouter: true, mode: "pinned", hosts: cfg.lumenPaidZdrProviders ?? haikuSharedRoute.hosts, requireZeroRetention: true, gate: "strict", active: true, event: "lumen_gateway_policy" }
      : { route: "lumen", tier: "Lumen", model: cfg.chatModels.lumenFallback1, base: paid, expectsRouter: true, mode: "pinned", hosts: [cfg.lumenGatewayProvider], requireFree: true, gate: "strict", active: cfg.lumenChatRoute !== "staged", event: "lumen_gateway_policy" },
    { route: "nova", tier: "Nova", model: cfg.chatModels.nova, base: paid, expectsRouter: true, mode: "pinned", hosts: cfg.routeProviders.nova ?? [], gate: "evidence" },
    { route: "nebula", tier: "Nebula", model: cfg.chatModels.nebula, base: paid, expectsRouter: true, mode: "pinned", hosts: cfg.routeProviders.nebula ?? [], gate: "evidence" },
    vesperDirect
      ? { route: "vesper", tier: "Vulcan", model: cfg.chatModels.vesperDirect, base: cfg.providerBaseUrls.direct, mode: "deny", gate: "evidence" }
      : { route: "vesper", tier: "Vulcan", model: cfg.chatModels.vesper, base: paid, expectsRouter: true, mode: "pinned", hosts: cfg.vesperProviders ?? [], requireZeroRetention: true, exactTag: true, gate: "strict" },
    // Zenith (Slice 7): direct OpenAI Responses integration by default (no fallback), or strict router pins when CHAT_ZENITH_TRANSPORT=router.
    zenithDirect
      ? { route: "zenith", tier: "Zenith", model: cfg.chatModels.zenith, base: cfg.providerBaseUrls.study, mode: "direct", gate: "documented" }
      : { route: "zenith", tier: "Zenith", model: cfg.chatModels.zenith, base: paid, expectsRouter: true, mode: "pinned", hosts: cfg.zenithProviders, requireZeroRetention: true, exactTag: true, ...(zenithRequiresOrgAccess ? { requireOrgAccess: true } : {}), gate: "strict" },
    // Tecton (Build): its one host, held to the same standard as Zenith. Strict: closed until verified.
    { route: "tecton", tier: "Tecton", model: cfg.chatModels.tecton, base: paid, expectsRouter: true, mode: "pinned", hosts: cfg.tectonProviders ?? [], requireZeroRetention: true, gate: "strict" },
    // Third-party models on the router (Slice 7): the same standard, one route each. A model is listed only while its route is verified.
    ...(cfg.modelMarketplaceEnabled === false ? [] : ROUTER_MARKETPLACE_CANDIDATES.map((candidate) => ({
      route: marketplaceRoute(candidate.id), tier: candidate.provider, model: candidate.model, base: paid, expectsRouter: true, mode: "pinned", hosts: candidate.hosts, requireZeroRetention: true, gate: "strict",
    }))),
    // Third-party models on the maker's own API (GPT-6): the direct host, like Vulcan and Study, so not machine-verifiable here. Each is
    // listed only while its documented terms are attested and its live reference read is fresh (src/models/marketplace.js).
    ...(cfg.modelMarketplaceEnabled === false ? [] : DIRECT_MARKETPLACE_CANDIDATES.map((candidate) => ({
      route: marketplaceRoute(candidate.id), tier: candidate.provider, model: candidate.model, base: cfg.providerBaseUrls[candidate.connection ?? "study"], mode: "direct", gate: "documented",
    }))),
    { route: "study", tier: "Study", model: cfg.chatModels.study, base: cfg.providerBaseUrls.study, mode: "unpinned", gate: "evidence" },
    { route: "primary-chat", tier: "Lumen (staged rollback only)", model: cfg.chatModels.lumen, base: primary, mode: "unpinned", gate: "evidence", active: cfg.lumenChatRoute === "staged" },
    { route: "memory-extraction", tier: "background", model: cfg.memoryExtractionModel, base: primary, mode: "unpinned", gate: "evidence" },
    { route: "search-intent", tier: "background", model: cfg.searchIntentModel, base: primary, mode: "unpinned", gate: "evidence" },
    // Moderation is routed through OpenRouter and pinned to the one endpoint verified for ZDR. The API request repeats these controls.
    { route: "moderation", tier: "background", model: cfg.moderationModel, base: cfg.moderationApiUrl, expectsRouter: true, mode: "pinned", hosts: ["amazon-bedrock/us-east-2"], requireZeroRetention: true, exactTag: true, gate: "strict" },
    { route: "image-generation", tier: "Image", model: cfg.imageGenerationModel, base: paid, expectsRouter: true, mode: "unpinned", gate: "evidence" },
    // VibhavGPT Aura (owner-approved 2026-11-15): strict and pinned to its one host, which must not train on or publish prompts, and may keep
    // them for at most 30 days, the period the privacy policy discloses. Longer or unstated retention closes the route.
    { route: "image-aura", tier: "Aura", model: AURA_IMAGE_ENGINE, base: paid, expectsRouter: true, mode: "pinned", hosts: ["xai"], maxRetentionDays: AURA_MAX_RETENTION_DAYS, gate: "strict" },
    // Pinned to zero-retention hosts and strict: closed until verified, and only verified hosts are ever sent (routeHostsToSend).
    { route: "auto-classifier", tier: "Auto", model: AUTO_CLASSIFIER_MODEL, base: "https://openrouter.ai/api/v1", expectsRouter: true, mode: "pinned", hosts: [...AUTO_CLASSIFIER_HOSTS], requireZeroRetention: true, gate: "strict" },
  ];
  return routes
    .filter((route) => route.model)
    .map((route) => {
      const verifiable = isRouter(route.base);
      // A route that expects the router but is configured with another base URL: closed, whatever its gate (fail closed).
      const baseNotRouter = route.expectsRouter === true && !verifiable;
      // For unpinned models the account decides which hosts are eligible: it excludes paid hosts that train, not free ones.
      const accountExcludesTraining = !freeModel(route.model);
      // Unpinned free models on the router are only safe if every host passes; they are held strictly.
      const gate = route.mode === "unpinned" && !accountExcludesTraining ? "strict" : route.gate;
      return { active: true, expectsRouter: false, ...route, gate, host: hostOf(route.base), verifiable, baseNotRouter, accountExcludesTraining };
    });
}

const stateQueryFor = (route) => ({
  model: route.model,
  hosts: route.mode === "pinned" ? route.hosts : null,
  exactTag: Boolean(route.exactTag),
  requireOrgAccess: Boolean(route.requireOrgAccess),
});

/** May a request go to this route now? */
export function routeAllowed(name, cfg = config) {
  if (name === "zenith" && (cfg.zenithTransport || "direct") === "direct") {
    return zenithRouteState(cfg).approved;
  }
  const route = routeInventory(cfg).find((entry) => entry.route === name);
  if (!route) return true;
  if (route.baseNotRouter) return false;
  if (!route.verifiable) return true;
  const state = routePolicyState(name, stateQueryFor(route));
  if (route.gate === "strict") return state.verified;
  // Closed only when every host examined was ruled out by its published policy; a host name that does not match, a page that could not
  // be read or a failed fetch is logged as unverified and never takes a protected route down.
  return !(state.status === "failed" && state.positiveEvidence);
}

/**
 * The hosts a pinned route may send as `order` and `only`.
 *   - On the router (every production route): only the configured pins the guard verified, in configured order, from a result that is
 *     current (routePolicyState: same model and host list, and checked within GUARD_MAX_AGE_MS). Empty when the route is not verified
 *     now, so the caller fails closed: a pin the guard did not pass is never sent, and neither is the unchecked configured list.
 *   - A route that expects the router but has another base URL: [] (closed; "base-not-router").
 *   - A pinned route that is direct by design (not on the router, not expecting it): its configured list, as before.
 */
export function routeHostsToSend(name, cfg = config) {
  const route = routeInventory(cfg).find((entry) => entry.route === name);
  if (!route || route.mode !== "pinned") return [];
  const configured = [...(route.hosts ?? [])];
  if (route.baseNotRouter) return [];
  if (!route.verifiable) return configured;
  const state = routePolicyState(name, stateQueryFor(route));
  if (!state.verified) return [];
  return configured.filter((host) => (state.verifiedHosts ?? []).includes(host));
}

/** The routes the guard checks (every route on the router). */
export function guardedRoutes(cfg = config) {
  return routeInventory(cfg).filter((route) => route.verifiable).map(({ route, model, mode, hosts, requireFree, requireZeroRetention, maxRetentionDays, accountExcludesTraining, exactTag, requireOrgAccess, event }) => ({
    route, model, mode, hosts: mode === "pinned" ? hosts : null, requireFree: Boolean(requireFree), requireZeroRetention: Boolean(requireZeroRetention), ...(Number.isFinite(maxRetentionDays) ? { maxRetentionDays } : {}), ...(exactTag ? { exactTag: true } : {}), ...(requireOrgAccess ? { requireOrgAccess: true } : {}), accountExcludesTraining, ...(event ? { event } : {}),
  }));
}

/**
 * The error-level line for routes that expect the router but have another base URL, or null when there are none. Route names and the
 * host name only: never a full URL, key or model setting. Logged at boot next to the inventory line.
 */
export function baseNotRouterReport(cfg = config) {
  const closed = routeInventory(cfg).filter((route) => route.baseNotRouter);
  if (!closed.length) return null;
  return { event: "route_base_not_router", routes: closed.map((route) => route.route), host: closed[0].host };
}

/** The boot line: what every route sends to and what the guard decided. Names only. */
export function routeInventoryReport(cfg = config) {
  return {
    event: "route_inventory",
    routes: routeInventory(cfg).map((route) => {
      const state = route.verifiable ? routePolicyState(route.route, stateQueryFor(route)) : null;
      return {
        route: route.route, tier: route.tier, active: route.active, model: route.model, host: route.host, mode: route.mode, gate: route.gate,
        verification: route.route === "zenith" && route.mode === "direct"
          ? zenithRouteState(cfg).reason
          : route.baseNotRouter ? "base-not-router" : route.verifiable ? (state.verified ? "verified" : state.reason) : "not-machine-verifiable",
        allowedHosts: state?.allowedHosts ?? [],
        allowed: routeAllowed(route.route, cfg),
      };
    }),
  };
}

/** Current configuration + ZDR verification status for Zenith (never substitutes another model or host). */
export function zenithRouteState(cfg = config, { now = Date.now() } = {}) {
  const model = cfg.chatModels?.zenith?.trim?.() || null;
  if ((cfg.zenithTransport || "direct") === "direct") {
    if (!model) {
      return { model: null, hosts: [], configured: false, approved: false, reason: "route-not-configured" };
    }
    if (!cfg.providerKeys?.study?.trim?.() || !cfg.providerBaseUrls?.study) {
      return { model, hosts: [], configured: false, approved: false, reason: "missing-direct-credential" };
    }
    if (isRouter(cfg.providerBaseUrls.study)) {
      return { model, hosts: [], configured: false, approved: false, reason: "direct-base-not-direct" };
    }
    if (cfg.zenithDirectZdrVerified !== true) {
      return {
        model,
        hosts: ["direct"],
        configured: true,
        approved: false,
        reason: "openai-project-zdr-unverified",
        missingPolicyFlags: ["zdr", "dataSharingOff"],
        missingEvidence: `exact project ZDR approval and data-sharing opt-out not verified for direct ${model} (store:false alone is not ZDR)`,
      };
    }
    return { model, hosts: ["direct"], configured: true, approved: true, reason: "verified" };
  }
  const hosts = Array.isArray(cfg.zenithProviders) ? [...cfg.zenithProviders] : [];
  if (!model || hosts.length === 0) {
    return { model, hosts, configured: false, approved: false, reason: "missing-endpoint-tag" };
  }
  const route = routeInventory(cfg).find((entry) => entry.route === "zenith");
  if (route?.baseNotRouter) {
    return { model, hosts, configured: false, approved: false, reason: "base-not-router" };
  }
  if (!cfg.providerKeys?.paid?.trim?.() || !cfg.providerBaseUrls?.paid) {
    return { model, hosts, configured: false, approved: false, reason: "missing-router-credential" };
  }
  const state = routePolicyState("zenith", { ...stateQueryFor(route), now });
  if (!state.verified) {
    return {
      model,
      hosts,
      configured: true,
      approved: false,
      reason: state.reason === "not-checked" ? "policy-unverified" : state.reason,
      ...(Array.isArray(state.evidence?.missingPolicyFlags) ? { missingPolicyFlags: state.evidence.missingPolicyFlags } : {}),
      ...(state.evidence?.missingEvidence ? { missingEvidence: state.evidence.missingEvidence } : {}),
    };
  }
  return {
    model,
    hosts: [...(state.verifiedHosts ?? [])],
    configured: true,
    approved: routeAllowed("zenith", cfg) && routeHostsToSend("zenith", cfg).length > 0,
    reason: "verified",
  };
}
