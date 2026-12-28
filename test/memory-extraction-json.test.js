// Memory extraction asks for JSON mode and reads the reply whatever the key order, with or without supersededFacts, and through a code
// fence or a reasoning preface. Nothing leaves the machine: the provider is an injected fake, and its replies save nothing.
import { blockOutbound } from "./synthetic-environment.js";
import test from "node:test";
import assert from "node:assert/strict";

const { config } = await import("../src/config.js");
const { extractAndSaveFacts, parseJsonLoose } = await import("../src/memory/service.js");

const FACT = { content: "User studies chemistry.", category: "academics", area: null };

test("the parser does not depend on key order: supersededFacts may come before facts", () => {
  const parsed = parseJsonLoose(JSON.stringify({ supersededFacts: ["User studies physics."], facts: [FACT] }));
  assert.deepEqual(parsed.facts, [FACT]);
  assert.deepEqual(parsed.supersededFacts, ["User studies physics."]);
});

test("supersededFacts is optional, and becomes [] when it is missing or not an array", () => {
  assert.deepEqual(parseJsonLoose(JSON.stringify({ facts: [FACT] })).supersededFacts, []);
  assert.deepEqual(parseJsonLoose(JSON.stringify({ facts: [FACT], supersededFacts: "none" })).supersededFacts, []);
  assert.deepEqual(parseJsonLoose('{"facts":[]}'), { facts: [], supersededFacts: [] });
});

test("a fenced reply, a reasoning preface and surrounding whitespace are all read", () => {
  const body = JSON.stringify({ facts: [FACT] });
  assert.deepEqual(parseJsonLoose(`\n  ${body}  \n`).facts, [FACT]);
  assert.deepEqual(parseJsonLoose("```json\n" + body + "\n```").facts, [FACT]);
  assert.deepEqual(parseJsonLoose("Here it is:\n```\n" + body + "\n```\nDone.").facts, [FACT]);
  assert.deepEqual(parseJsonLoose(`<think>The user said they study chemistry {so one fact}.</think>\n${body}`).facts, [FACT]);
  // A worked example in the preface never wins over the final answer, and a brace inside a string does not confuse the scan.
  const example = JSON.stringify({ facts: [{ content: "User likes example {braces}.", category: "interests", area: null }] });
  assert.deepEqual(parseJsonLoose(`For example ${example} would be wrong here. Final answer: ${body}`).facts, [FACT]);
});

test("output with no JSON object holding a facts array is unparseable (null)", () => {
  for (const text of ["", "   ", "I could not find any facts.", "{not json}", '{"facts": "none"}', '["User studies chemistry."]', '{"items":[]}', "null", "```json\n{\"facts\": [\n```", 42, null, undefined]) {
    assert.equal(parseJsonLoose(text), null, `expected null for ${JSON.stringify(text)}`);
  }
});

test("the extraction request asks for JSON mode, and its system prompt names JSON and the facts object", async (t) => {
  const outbound = blockOutbound();
  t.after(() => outbound.restore());
  const saved = { key: config.providerKeys.primaryFree, url: config.providerBaseUrls.primaryFree, model: config.memoryExtractionModel, approved: config.lumenPrimaryApproved };
  config.providerKeys.primaryFree = "fixture-key"; config.providerBaseUrls.primaryFree = "https://primary.test/v1"; config.memoryExtractionModel = "fixture/memory-model"; config.lumenPrimaryApproved = true;
  t.after(() => { config.providerKeys.primaryFree = saved.key; config.providerBaseUrls.primaryFree = saved.url; config.memoryExtractionModel = saved.model; config.lumenPrimaryApproved = saved.approved; });
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"facts":[]}' } }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  assert.deepEqual(await extractAndSaveFacts("user-1", "I study chemistry", [], { fetchImpl }), []);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://primary.test/v1/chat/completions");
  assert.deepEqual(requests[0].body.response_format, { type: "json_object" });
  assert.equal(requests[0].body.model, "fixture/memory-model");
  const system = requests[0].body.messages.find((message) => message.role === "system").content;
  assert.match(system, /JSON object/);
  assert.match(system, /"facts"/);
  assert.match(system, /supersededFacts may be omitted/);
  assert.deepEqual(outbound.blocked, []);
});
