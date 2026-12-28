/**
 * The connectors directory's catalog and its search and filters (2026-11-26).
 *
 * Available connectors are the server's (TOOLKIT_METADATA: they connect and have tools in chat). Planned connectors (planned-connectors.js)
 * are listed separately and never connectable: each is a service the existing connection service supports, but VibhavGPT has no tools for
 * it yet. These tests check the catalog's shape and the directory's behaviour; nothing here talks to a provider.
 */
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const { PLANNED_CONNECTORS } = await import("../frontend/src/components/extensions/planned-connectors.js");
const D = await import("../frontend/src/components/extensions/connector-directory.js");
const { TOOLKIT_METADATA } = await import("../src/connectors/composio-adapter.js");

const serverConnectors = Object.values(TOOLKIT_METADATA);
const published = serverConnectors.filter((connector) => connector.catalogVisible !== false);

// ---- Catalog shape -------------------------------------------------------------------------------------------------------------------------
test("planned connectors: unique ids, every required field, a valid category, and marked planned", () => {
  const ids = PLANNED_CONNECTORS.map((connector) => connector.id);
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  const names = PLANNED_CONNECTORS.map((connector) => connector.name.toLowerCase());
  assert.equal(new Set(names).size, names.length, "names are unique");
  for (const connector of PLANNED_CONNECTORS) {
    assert.deepEqual(Object.keys(connector).sort(), ["availability", "category", "id", "name"], connector.id);
    assert.match(connector.id, /^[a-z0-9][a-z0-9_]*$/, `${connector.id}: a plain lowercase id`);
    assert.ok(connector.name.trim() && connector.name === connector.name.trim(), `${connector.id}: a name`);
    assert.ok(D.CONNECTOR_CATEGORIES.includes(connector.category), `${connector.id}: "${connector.category}" is a directory category`);
    assert.equal(connector.availability, "planned");
    assert.ok(Object.isFrozen(connector));
  }
  assert.ok(Object.isFrozen(PLANNED_CONNECTORS));
});

test("planned and available never overlap: a service is either connectable now or planned, never both", () => {
  const serverIds = new Set(serverConnectors.map((connector) => connector.id));
  const serverNames = new Set(serverConnectors.map((connector) => connector.name.toLowerCase()));
  for (const connector of PLANNED_CONNECTORS) {
    assert.ok(!serverIds.has(connector.id), `${connector.id} is already available`);
    assert.ok(!serverNames.has(connector.name.toLowerCase()), `${connector.name} is already available`);
  }
});

test("the server's connectors use the directory's categories, and the catalog reaches 200+", () => {
  for (const connector of published) assert.ok(D.CONNECTOR_CATEGORIES.includes(connector.category), `${connector.id}: "${connector.category}"`);
  assert.equal(new Set(D.CONNECTOR_CATEGORIES).size, D.CONNECTOR_CATEGORIES.length, "categories are unique");
  assert.ok(published.length + PLANNED_CONNECTORS.length >= 200, `${published.length} available + ${PLANNED_CONNECTORS.length} planned`);
  // Every category the filter row offers has something in it.
  const used = new Set([...published, ...PLANNED_CONNECTORS].map((connector) => connector.category));
  for (const category of D.CONNECTOR_CATEGORIES) assert.ok(used.has(category), `${category} is used`);
});

test("no AI model vendor, and not the connection service itself, is listed or named", () => {
  const banned = /openai|anthropic|claude|groq|gemini|mistral|cohere|perplexity|deepseek|hugging ?face|replicate|stability|elevenlabs|copilot|chatgpt|composio|\bmcp\b/i;
  for (const connector of PLANNED_CONNECTORS) {
    assert.doesNotMatch(connector.id, banned, connector.id);
    assert.doesNotMatch(connector.name, banned, connector.name);
  }
});

// ---- Search and filters --------------------------------------------------------------------------------------------------------------------
const available = [
  { id: "gmail", name: "Gmail", category: "Communication", status: "connected", description: "Read and send email." },
  { id: "github", name: "GitHub", category: "Developer", status: "disconnected", description: "Repositories and issues." },
  { id: "notion", name: "Notion", category: "Knowledge", status: "disconnected", description: "Pages and databases." },
  { id: "slack", name: "Slack", category: "Communication", status: "configuration_required" },
];
const planned = [
  { id: "hubspot", name: "HubSpot", category: "CRM & Sales", availability: "planned" },
  { id: "salesforce", name: "Salesforce", category: "CRM & Sales", availability: "planned" },
  { id: "discord", name: "Discord", category: "Communication", availability: "planned" },
];
const ids = (list) => list.map((connector) => connector.id);

test("search: by name, plain name, id, description or category; case-insensitive; empty shows all", () => {
  assert.deepEqual(ids(D.directoryView({ available, query: "" })), ["gmail", "github", "notion", "slack"]);
  assert.deepEqual(ids(D.directoryView({ available, query: "GIT" })), ["github"]);
  assert.deepEqual(ids(D.directoryView({ available, query: "databases" })), ["notion"], "the description");
  assert.deepEqual(ids(D.directoryView({ available, query: "communication" })), ["gmail", "slack"], "the category");
  assert.deepEqual(ids(D.directoryView({ available, query: "googledrive" })), [], "nothing invented");
  assert.deepEqual(ids(D.directoryView({ planned, availability: "planned", query: "sales" })), ["hubspot", "salesforce"]);
});

test("filters: status applies to available only; category narrows either view; planned never mixes into available", () => {
  assert.deepEqual(ids(D.directoryView({ available, planned, statusFilter: "connected" })), ["gmail"]);
  assert.deepEqual(ids(D.directoryView({ available, planned, statusFilter: "not_connected" })), ["github", "notion", "slack"]);
  assert.deepEqual(ids(D.directoryView({ available, planned, categoryFilter: "Communication" })), ["gmail", "slack"]);
  assert.deepEqual(ids(D.directoryView({ available, planned, availability: "planned", statusFilter: "connected" })), ["hubspot", "salesforce", "discord"], "no planned connector is connected; the status filter does not hide them");
  assert.deepEqual(ids(D.directoryView({ available, planned, availability: "planned", categoryFilter: "Communication" })), ["discord"]);
  assert.ok(D.directoryView({ available, planned }).every((connector) => connector.availability !== "planned"));
});

test("category choices: All first with its count, then the categories in the directory's order with counts, following the search", () => {
  assert.deepEqual(D.categoryChoices({ available }).map((c) => `${c.id}:${c.count}`), ["all:4", "Communication:2", "Developer:1", "Knowledge:1"]);
  assert.deepEqual(D.categoryChoices({ available, query: "git" }).map((c) => `${c.id}:${c.count}`), ["all:1", "Developer:1"]);
  assert.deepEqual(D.categoryChoices({ planned, availability: "planned" }).map((c) => `${c.id}:${c.count}`), ["all:3", "Communication:1", "CRM & Sales:2"]);
  // A chosen category stays offered at zero, so the control never holds a value it does not list.
  assert.deepEqual(D.categoryChoices({ available, query: "git", selected: "Knowledge" }).map((c) => `${c.id}:${c.count}`), ["all:1", "Developer:1", "Knowledge:0"]);
  // A category the server sends that the list does not know still shows, after the known ones.
  assert.deepEqual(D.categoryChoices({ available: [...available, { id: "x", name: "X", category: "Labs", status: "disconnected" }] }).map((c) => c.id).slice(-1), ["Labs"]);
});

test("the real catalog: every category chip in the planned view matches the planned list, and a monogram tone is stable", () => {
  const choices = D.categoryChoices({ planned: PLANNED_CONNECTORS, availability: "planned" });
  assert.equal(choices[0].count, PLANNED_CONNECTORS.length);
  assert.equal(choices.slice(1).reduce((sum, c) => sum + c.count, 0), PLANNED_CONNECTORS.length, "every planned connector is in exactly one category");
  assert.equal(D.monogramTone("hubspot"), D.monogramTone("hubspot"));
  for (const connector of PLANNED_CONNECTORS) {
    const tone = D.monogramTone(connector.id);
    assert.ok(Number.isInteger(tone) && tone >= 0 && tone < 5, "one of the five theme tints");
  }
  assert.deepEqual(D.AVAILABILITY_FILTERS.map((option) => option.id), ["available", "planned"]);
});
