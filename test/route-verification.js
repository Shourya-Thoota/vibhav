// Shared test helper: seed a current, verified route-guard state for the named routes, as the live guard records it after a passing
// check (route-policy-guard.js), so suites that exercise a router route do not need the network. Every route that expects the router
// is closed until verified, and the shared test base URL is the router's (test/setup-env.js).
//
// verifyRoutesForTests(routes, options)
//   routes:  route names from routeInventory() ("lumen", "nova", "vesper", "zenith", "tecton", "image-generation", "market:<id>", ...);
//            defaults to every route on the router in the current configuration.
//   options: { evidence } to put a specific endpoint record in the state (some routes read supported parameters from it).
// Call it after the suite has set its config (model, hosts, transport): the state is keyed to them, as in production.
// verifyRoutesBeforeEachTest() registers it as a file-level beforeEach, so each test starts with the routes verified for the config as
// it stands then; a test that changes a route's model or hosts in its body calls verifyRoutesForTests() again.
import { beforeEach } from "node:test";
import { resetRoutePolicyStateForTests } from "../src/chat/route-policy-guard.js";
import { routeInventory } from "../src/chat/route-inventory.js";

export function verifyRoutesForTests(routes = null, { evidence = null } = {}) {
  const inventory = routeInventory().filter((route) => route.verifiable);
  const wanted = routes === null ? inventory : routes.map((name) => {
    const route = inventory.find((entry) => entry.route === name);
    if (!route) throw new Error(`verifyRoutesForTests: no route "${name}" on the router in the current configuration`);
    return route;
  });
  for (const route of wanted) {
    const pinned = route.mode === "pinned";
    const hosts = pinned ? [...(route.hosts ?? [])] : null;
    resetRoutePolicyStateForTests(route.route, {
      status: "verified",
      reason: "verified",
      model: route.model,
      hosts: Array.isArray(hosts) ? hosts.join("|") : "*",
      checkedAt: Date.now(),
      evidence: evidence ?? { endpoint: { provider_name: hosts?.[0] ?? "fixture-host", supported_parameters: ["max_tokens", "temperature", "tools", "tool_choice", "reasoning", "response_format"] }, dataPolicy: { training: false, retainsPrompts: false, safetyRetention: false } },
      allowedHosts: hosts ?? [],
      verifiedHosts: hosts ?? [],
      exactTag: Boolean(route.exactTag),
      authenticated: Boolean(route.requireOrgAccess),
      positiveEvidence: false,
    });
  }
  return wanted.map((route) => route.route);
}

export function verifyRoutesBeforeEachTest(routes = null, options = {}) {
  beforeEach(() => { verifyRoutesForTests(routes, options); });
}

// For suites that answer the router with a local HTTP server: the route keeps the router's base URL (a route that expects the router is
// closed on any other), and this sends its requests to the local server instead. Nothing reaches the router.
export const TEST_ROUTER_BASE = "https://openrouter.ai/api/v1";
export function answerRouterLocally(localBase) {
  const next = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url?.url;
    return next(typeof href === "string" && href.startsWith(TEST_ROUTER_BASE) ? `${localBase}${href.slice(TEST_ROUTER_BASE.length)}` : url, init);
  };
}
