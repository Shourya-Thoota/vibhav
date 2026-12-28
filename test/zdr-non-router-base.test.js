import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyRoutesForTests, TEST_ROUTER_BASE } from "./route-verification.js";

// Owner decision: every route that expects the router (expectsRouter) is closed when the paid base URL is anything else. Its privacy
// rests on the router's policy check and provider block, and the policy check always reads the router, whatever the base is, so a
// verified result says nothing about another host. Closed quietly: nothing is sent, the boot line says "base-not-router", and one
// error-level line names the routes. Direct-by-design routes keep their documented handling. There is no override of any kind.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
const { config } = await import("../src/config.js");
const { routeInventory, routeAllowed, routeHostsToSend, guardedRoutes, routeInventoryReport, baseNotRouterReport } = await import("../src/chat/route-inventory.js");
const { callModelWithFallback, lumenStageApproval } = await import("../src/chat/providers.js");
const { generateImage } = await import("../src/generation/service.js");
const { IMAGE_MODELS } = await import("../src/generation/image-models.js");
const { resetLumenGatewayGuardForTests } = await import("../src/chat/lumen-gateway-guard.js");

const NOT_ROUTER = "https://inference-proxy.example.test/api/v1";
const DIRECT_BY_DESIGN = ["study", "primary-chat", "memory-extraction", "search-intent"];

// Pinned routes need hosts and models to be in the inventory with something to send.
function configureRoutes(t, paid) {
  const saved = {
    paid: config.providerBaseUrls.paid, key: config.providerKeys.paid, chatModels: { ...config.chatModels }, routeProviders: { ...config.routeProviders },
    zenithProviders: config.zenithProviders, zenithTransport: config.zenithTransport, zenithDirectZdrVerified: config.zenithDirectZdrVerified, tectonProviders: config.tectonProviders, lumenChatRoute: config.lumenChatRoute,
    lumenPaidZdrProviders: config.lumenPaidZdrProviders, vesperTransport: config.vesperTransport, imageGenerationModel: config.imageGenerationModel,
    nebulaDataPolicyVerified: config.nebulaDataPolicyVerified,
  };
  t.after(() => {
    Object.assign(config, { zenithProviders: saved.zenithProviders, zenithTransport: saved.zenithTransport, zenithDirectZdrVerified: saved.zenithDirectZdrVerified, tectonProviders: saved.tectonProviders, lumenChatRoute: saved.lumenChatRoute, lumenPaidZdrProviders: saved.lumenPaidZdrProviders, vesperTransport: saved.vesperTransport, imageGenerationModel: saved.imageGenerationModel, nebulaDataPolicyVerified: saved.nebulaDataPolicyVerified });
    config.providerBaseUrls.paid = saved.paid; config.providerKeys.paid = saved.key;
    config.chatModels = saved.chatModels; config.routeProviders = saved.routeProviders;
  });
  config.providerBaseUrls.paid = TEST_ROUTER_BASE;
  config.providerKeys.paid = "fixture-router-key";
  config.chatModels = { ...config.chatModels, nova: "fixture/nova", nebula: "fixture/nebula", vesper: "fixture/vesper", zenith: "fixture/zenith", tecton: "fixture/tecton", lumenFallback1: "fixture/lumen" };
  config.routeProviders = { ...config.routeProviders, nova: ["host-a"], nebula: ["host-b"] };
  config.nebulaDataPolicyVerified = true;
  config.zenithTransport = "router";
  config.zenithProviders = ["host-c"];
  config.tectonProviders = ["host-d"];
  config.lumenChatRoute = "paid-zdr";
  config.lumenPaidZdrProviders = ["host-e"];
  config.vesperTransport = "router";
  config.imageGenerationModel = "fixture/image";
  // Verified on the router first, so the test shows that a verified result does not open a route once its base is something else.
  verifyRoutesForTests();
  config.providerBaseUrls.paid = paid;
}

test("on a base that is not the router, every route that expects the router is closed, has no hosts to send, and reports base-not-router", (t) => {
  configureRoutes(t, NOT_ROUTER);
  const expecting = routeInventory().filter((route) => route.expectsRouter && route.base === NOT_ROUTER);
  const names = expecting.map((route) => route.route);
  for (const name of ["lumen", "nova", "nebula", "vesper", "zenith", "tecton", "image-generation", "image-aura"]) assert.ok(names.includes(name), `${name} expects the router`);
  const report = routeInventoryReport();
  for (const route of expecting) {
    assert.equal(route.baseNotRouter, true, route.route);
    assert.equal(routeAllowed(route.route), false, `${route.route} is closed`);
    assert.deepEqual(routeHostsToSend(route.route), [], `${route.route} sends no hosts`);
    const line = report.routes.find((entry) => entry.route === route.route);
    assert.equal(line.verification, "base-not-router", route.route);
    assert.equal(line.allowed, false, route.route);
  }
  // Not checked by the guard either (it cannot check another host).
  assert.deepEqual(guardedRoutes().filter((route) => names.includes(route.route)), []);
  // The error-level line: the closed routes and the host name, nothing else (no URL, key or model).
  const closed = baseNotRouterReport();
  assert.deepEqual(Object.keys(closed).sort(), ["event", "host", "routes"]);
  assert.equal(closed.event, "route_base_not_router");
  assert.equal(closed.host, "inference-proxy.example.test");
  assert.deepEqual(closed.routes, names);
  assert.doesNotMatch(JSON.stringify(closed), /https?:|fixture-router-key|fixture\//);
});

test("the auto classifier is always on the router (its base is fixed), so a different paid base does not close it", (t) => {
  configureRoutes(t, NOT_ROUTER);
  const route = routeInventory().find((entry) => entry.route === "auto-classifier");
  assert.equal(route.expectsRouter, true);
  assert.equal(route.baseNotRouter, false);
  assert.ok(!baseNotRouterReport().routes.includes("auto-classifier"));
});

test("on the router, the same routes are open once verified, and nothing reports base-not-router", (t) => {
  configureRoutes(t, TEST_ROUTER_BASE);
  for (const name of ["lumen", "nova", "nebula", "vesper", "zenith", "tecton", "image-generation"]) assert.equal(routeAllowed(name), true, name);
  assert.deepEqual(routeHostsToSend("zenith"), ["host-c"]);
  assert.equal(baseNotRouterReport(), null);
  assert.ok(!routeInventoryReport().routes.some((entry) => entry.verification === "base-not-router"));
});

test("nothing is sent: each chat route that expects the router refuses before any request on a base that is not the router", async (t) => {
  configureRoutes(t, NOT_ROUTER);
  for (const modelKey of ["lumen", "nova", "nebula", "vesper", "zenith", "tecton"]) {
    const sent = [];
    await assert.rejects(
      callModelWithFallback(modelKey, [{ role: "user", content: "hello" }], undefined, { fetchImpl: async (url) => { sent.push(String(url)); return Response.json({}); }, maxRetries: 0 }),
      (error) => error?.code === "inference-unavailable" || error?.status === 503,
      modelKey,
    );
    assert.deepEqual(sent, [], `${modelKey}: no request was sent`);
  }
});

test("nothing is sent: image generation refuses before reserving or sending on a base that is not the router", async (t) => {
  configureRoutes(t, NOT_ROUTER);
  const sent = [];
  let reserved = 0;
  await assert.rejects(generateImage({ userId: "u", prompt: "a lighthouse", imageModel: IMAGE_MODELS.prism }, {
    reserve: async () => { reserved += 1; return { id: "r" }; }, finalize: async () => {}, cancel: async () => {},
    fetchImpl: async (url) => { sent.push(String(url)); return Response.json({}); },
  }));
  assert.equal(reserved, 0);
  assert.deepEqual(sent, []);
});

test("the Lumen gateway stays closed on a base that is not the router, even with a verified gateway policy", (t) => {
  const saved = { paid: config.providerBaseUrls.paid, route: config.lumenChatRoute, model: config.chatModels.lumenFallback1, gateway: config.lumenApprovals.gateway, provider: config.lumenGatewayProvider };
  t.after(() => {
    config.providerBaseUrls.paid = saved.paid; config.lumenChatRoute = saved.route; config.chatModels.lumenFallback1 = saved.model;
    config.lumenApprovals.gateway = saved.gateway; config.lumenGatewayProvider = saved.provider; resetLumenGatewayGuardForTests();
  });
  config.providerBaseUrls.paid = TEST_ROUTER_BASE;
  config.lumenChatRoute = "gateway";
  config.chatModels.lumenFallback1 = "fixture/lumen-gateway";
  config.lumenApprovals.gateway = { approved: true, model: "fixture/lumen-gateway" };
  config.lumenGatewayProvider = "host-g";
  verifyRoutesForTests(["lumen"]);
  assert.deepEqual(lumenStageApproval("gatewayFree"), { approved: true, reason: "approved" }, "precondition: open on the router");
  config.providerBaseUrls.paid = NOT_ROUTER;
  assert.deepEqual(lumenStageApproval("gatewayFree"), { approved: false, reason: "base-not-router" });
});

test("moderation now requires the verified OpenRouter route and closes on any other base", (t) => {
  configureRoutes(t, NOT_ROUTER);
  const originalUrl = config.moderationApiUrl;
  t.after(() => { config.moderationApiUrl = originalUrl; });
  config.moderationApiUrl = `${NOT_ROUTER}/chat/completions`;
  const moderation = routeInventory().find((entry) => entry.route === "moderation");
  assert.ok(moderation);
  assert.equal(moderation.expectsRouter, true);
  assert.equal(moderation.baseNotRouter, true);
  assert.equal(routeAllowed("moderation"), false);
  assert.deepEqual(routeHostsToSend("moderation"), []);
});

test("direct-by-design routes are unchanged on a base that is not the router", (t) => {
  configureRoutes(t, NOT_ROUTER);
  const saved = { lumen: config.chatModels.lumen, memory: config.memoryExtractionModel, search: config.searchIntentModel, lumenRoute: config.lumenChatRoute };
  t.after(() => Object.assign(config, { memoryExtractionModel: saved.memory, searchIntentModel: saved.search, lumenChatRoute: saved.lumenRoute }));
  // Every direct route in the inventory (a route with no model is left out of it).
  config.vesperTransport = "direct";
  config.lumenChatRoute = "staged";
  config.chatModels = { ...config.chatModels, study: "fixture-study", vesperDirect: "fixture-vulcan-direct", lumen: "fixture-primary" };
  Object.assign(config, { memoryExtractionModel: "fixture-memory", searchIntentModel: "fixture-search" });
  const inventory = routeInventory();
  for (const name of [...DIRECT_BY_DESIGN, "vesper"]) {
    const route = inventory.find((entry) => entry.route === name);
    assert.ok(route, name);
    assert.equal(route.expectsRouter, false, `${name} is direct by design`);
    assert.equal(route.baseNotRouter, false, name);
    if (!route.verifiable) assert.equal(routeAllowed(name), true, `${name}: as before, not machine-verifiable and not closed by this change`);
  }
  for (const route of inventory.filter((entry) => entry.route.startsWith("market:") && entry.mode === "direct")) {
    assert.equal(route.expectsRouter, false, route.route);
    assert.equal(route.baseNotRouter, false, route.route);
  }
  assert.ok(!baseNotRouterReport().routes.includes("vesper"), "Vulcan direct is not reported");
});

test("no override: the closure has no flag, allow-list or environment escape", () => {
  const source = readFileSync(new URL("../src/chat/route-inventory.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /process\.env/);
  assert.match(source, /const baseNotRouter = route\.expectsRouter === true && !verifiable;/);
  assert.match(source, /if \(route\.baseNotRouter\) return false;/);
  assert.match(source, /if \(route\.baseNotRouter\) return \[\];/);
  // Every expectsRouter in the inventory is a literal true.
  for (const match of source.matchAll(/expectsRouter: ([^,}\s]+)/g)) assert.ok(match[1] === "true" || match[1] === "false", match[0]);
});

test("the server writes the base-not-router line at error level, right after the boot inventory line", () => {
  const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const inventoryAt = server.indexOf("console.info(JSON.stringify(routeInventoryReport()));");
  const errorAt = server.indexOf("if (notRouter) console.error(JSON.stringify({ event: notRouter.event, routes: notRouter.routes, host: notRouter.host }));");
  assert.ok(inventoryAt > 0 && errorAt > inventoryAt);
  assert.match(server, /const notRouter = baseNotRouterReport\(\);/);
});

test("the shared test guard refuses any request to the router, so no test can reach it", async () => {
  await assert.rejects(fetch("https://openrouter.ai/api/v1/models"), /Blocked outbound request to the router in tests/);
  await assert.rejects(fetch(new URL("https://eu.openrouter.ai/api/v1/models")), /Blocked outbound request to the router in tests/);
});
