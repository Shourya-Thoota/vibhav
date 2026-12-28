// The real-model smoke's geometry checks (scripts/smoke-geometry.mjs), on deterministic fixtures (2026-11-23). The first smoke's checks
// passed a solid raised disc as "a 4 mm coaster with a raised rim"; these must tell a real rim from that, and report overall height, centre
// thickness and rim rise as three different numbers.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateStl } from "../src/build/model-spec.js";
import { coasterDesignChecks, measureCoaster } from "../scripts/smoke-geometry.mjs";

const fixture = (name) => readFile(new URL(`./fixtures/build-smoke-2026-11-23/${name}`, import.meta.url), "utf8");
const stlOf = (spec) => generateStl(typeof spec === "string" ? JSON.parse(spec) : spec).stl;
const coaster = (parts) => ({ format: "vibhavgpt-model/1", name: "Coaster", units: "mm", parts });
const A = { diameter: 100, centreThickness: 4 };
const B = { diameter: 110, centreThickness: 5 };

test("a. a correct ring-shaped rim (one stepped revolve) passes, with overall height, centre thickness and rim rise kept apart", () => {
  const stl = stlOf(coaster([{ type: "revolve", profile: [[0, 0], [50, 0], [50, 6], [47, 6], [47, 4], [0, 4]], segments: 96 }]));
  const result = coasterDesignChecks(stl, A);
  assert.ok(result.checks.every((c) => c.pass), JSON.stringify(result.checks));
  assert.deepEqual([result.measured.overallHeight, result.measured.centreThickness, result.measured.rimRise], [6, 4, 2]);
  assert.equal(result.measured.centreFlat, true);
});

test("a. a rounded rim (a torus resting on the edge of the plate) also passes", () => {
  const stl = stlOf(coaster([{ type: "cylinder", radius: 50, height: 4, segments: 96 }, { type: "torus", majorRadius: 48, minorRadius: 1.5, segments: 96, tubeSegments: 16, position: [0, 0, 4] }]));
  const result = coasterDesignChecks(stl, A);
  assert.ok(result.checks.every((c) => c.pass), JSON.stringify(result.checks));
  assert.equal(result.measured.centreThickness, 4);
  assert.ok(result.measured.rimRise > 1.4 && result.measured.rimRise <= 1.5, String(result.measured.rimRise));
});

test("b. the exact solid raised disc from the smoke fails: 8 mm at the centre, no rim, though its overall bounds are right", async () => {
  for (const [name, expected] of [["A-model.json", A], ["B-model.json", B]]) {
    const stl = stlOf(await fixture(name));
    const result = coasterDesignChecks(stl, expected);
    const passes = Object.fromEntries(result.checks.map((c) => [c.name, c.pass]));
    assert.equal(passes[`diameter about ${expected.diameter} mm (X and Y)`], true, `${name}: the diameter is right`);
    assert.equal(passes[`centre (base) thickness about ${expected.centreThickness} mm`], false, `${name}: the centre is not the asked thickness`);
    assert.equal(result.measured.centreThickness, 8, `${name}: 8 mm through the centre`);
    assert.equal(result.measured.overallHeight, 8);
    assert.equal(result.measured.rimRise, 0, `${name}: nothing rises above the centre`);
    assert.equal(result.checks.at(-1).pass, false, `${name}: no annular edge`);
  }
});

test("b. the smoke's own replies contradict the measured fixtures (why the model's prose is no longer shown)", async () => {
  const replyA = await fixture("A-reply.txt");
  assert.match(replyA, /100 mm across and 4 mm thick/);
  assert.match(replyA, /raised rim is 6 mm high/);
  const m = measureCoaster(stlOf(await fixture("A-model.json")));
  assert.notEqual(m.centreThickness, 4);
  assert.equal(m.rimRise, 0);
});

test("c. a real rim on the wrong centre thickness fails only the thickness check", () => {
  const stl = stlOf(coaster([{ type: "revolve", profile: [[0, 0], [50, 0], [50, 8], [47, 8], [47, 6], [0, 6]], segments: 96 }]));
  const result = coasterDesignChecks(stl, A);
  const failed = result.checks.filter((c) => !c.pass).map((c) => c.name);
  assert.deepEqual(failed, ["centre (base) thickness about 4 mm"]);
  assert.equal(result.measured.centreThickness, 6);
});

test("a plain disc with no rim fails the rim checks, and a wrong diameter fails the diameter check", () => {
  const plain = coasterDesignChecks(stlOf(coaster([{ type: "cylinder", radius: 50, height: 4, segments: 96 }])), A);
  assert.deepEqual(plain.checks.filter((c) => !c.pass).length, 2);
  assert.equal(plain.measured.centreThickness, 4);
  const wide = coasterDesignChecks(stlOf(coaster([{ type: "revolve", profile: [[0, 0], [55, 0], [55, 6], [52, 6], [52, 4], [0, 4]], segments: 96 }])), A);
  assert.equal(wide.checks[0].pass, false);
  assert.equal(wide.checks[1].pass, true, "its centre thickness is still right");
});
