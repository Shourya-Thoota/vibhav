// Build's 3D helper (src/build/model-spec.js; owner decision, 2026-11-16): Tecton describes a model as JSON and the server generates the
// STL. Checks: the schema and its limits, valid closed outward-facing geometry for every part type, the same bytes every time, and the
// Build reply path (the description is saved, the generated STL is added and becomes the entry).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODEL_SPEC_FORMAT, MODEL_SPEC_LIMITS, ModelSpecError, diagnoseJsonStructure, generateStl, parseModelSpec, validateModelSpec } from "../src/build/model-spec.js";
import { extractBuildArtifact } from "../src/build/artifacts.js";
import { readModel } from "../frontend/src/model3d.js";

const spec = (parts, extra = {}) => ({ format: MODEL_SPEC_FORMAT, name: "Test", units: "mm", parts, ...extra });
const PLATE = spec([{ type: "revolve", profile: [[0, 0], [50, 0], [60, 10], [60, 12], [57, 12], [48, 3], [0, 3]] }], { name: "Dinner plate" });

// Every edge used exactly once in each direction (closed), and a positive signed volume (faces point outward).
function solidity(stl) {
  const v = [...stl.matchAll(/vertex (\S+) (\S+) (\S+)/g)].map((m) => m.slice(1, 4).map(Number));
  const key = (p) => p.map((x) => x.toFixed(4)).join(",");
  const edges = new Map();
  let volume = 0;
  for (let i = 0; i < v.length; i += 3) {
    const [a, b, c] = [v[i], v[i + 1], v[i + 2]];
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) { const k = `${key(p)}>${key(q)}`; edges.set(k, (edges.get(k) ?? 0) + 1); }
  }
  let open = 0;
  for (const [k, n] of edges) { const [p, q] = k.split(">"); if ((edges.get(`${q}>${p}`) ?? 0) !== n) open += 1; }
  return { volume, open };
}

test("every part type gives closed, outward-facing geometry of the right size and volume", () => {
  const cases = [
    [{ type: "box", size: [10, 20, 30] }, [10, 20, 30], 6000],
    [{ type: "cylinder", radius: 5, height: 10, segments: 128 }, [10, 10, 10], Math.PI * 25 * 10],
    [{ type: "cone", radiusBottom: 5, radiusTop: 0, height: 10, segments: 128 }, [10, 10, 10], (Math.PI * 25 * 10) / 3],
    [{ type: "sphere", radius: 5, segments: 96, rings: 48 }, [10, 10, 10], (4 / 3) * Math.PI * 125],
    [{ type: "torus", majorRadius: 10, minorRadius: 2, segments: 128, tubeSegments: 48 }, [24, 24, 4], 2 * Math.PI ** 2 * 10 * 4],
    [{ type: "ring", outerRadius: 10, innerRadius: 6, height: 3, segments: 256 }, [20, 20, 3], Math.PI * (100 - 36) * 3],
  ];
  for (const [part, size, volume] of cases) {
    const out = generateStl(spec([part]));
    assert.deepEqual(out.size.map((v) => Number(v.toFixed(3))), size, `${part.type}: size`);
    const s = solidity(out.stl);
    assert.equal(s.open, 0, `${part.type}: closed`);
    assert.ok(s.volume > 0, `${part.type}: faces point outward`);
    assert.ok(Math.abs(s.volume - volume) / volume < 0.02, `${part.type}: volume ${s.volume.toFixed(1)} close to ${volume.toFixed(1)}`);
  }
});

test("a plate made by revolving a profile: 120 x 120 x 12 mm, closed, valid STL whichever way the profile is written", () => {
  const out = generateStl(PLATE);
  assert.deepEqual(out.size, [120, 120, 12]);
  assert.equal(out.units, "mm");
  const s = solidity(out.stl);
  assert.equal(s.open, 0);
  assert.ok(s.volume > 0);
  const reversed = generateStl(spec([{ type: "revolve", profile: PLATE.parts[0].profile.slice().reverse() }]));
  assert.ok(solidity(reversed.stl).volume > 0, "the direction of the profile does not matter");
  const model = readModel(out.stl, "plate.stl");
  assert.equal(model.triangles, out.triangles, "the shared STL reader agrees");
  assert.match(out.stl, /^solid Dinner_plate\n  facet normal /);
  assert.match(out.stl, /endsolid Dinner_plate\n$/);
});

test("parts are placed and rotated; the same description always gives the same bytes", () => {
  const moved = generateStl(spec([{ type: "box", size: [10, 10, 10], position: [100, 0, 0] }, { type: "box", size: [10, 10, 10], rotation: [0, 0, 45] }]));
  assert.ok(moved.size[0] > 110, "the second box is placed apart and turned");
  assert.equal(generateStl(PLATE).stl, generateStl(PLATE).stl);
});

test("the schema is strict: wrong format, unknown fields or types, bad numbers and limits are refused with a reason", () => {
  const bad = [
    [{ ...PLATE, format: "other" }, /"format" must be/],
    [{ ...PLATE, units: "furlongs" }, /"units" must be one of/],
    [{ ...PLATE, parts: [] }, /at least one part/],
    [{ ...PLATE, extra: 1 }, /unknown field "extra"/],
    [spec([{ type: "pyramid" }]), /unknown type/],
    [spec([{ type: "box", size: [10, 10] }]), /list of three numbers/],
    [spec([{ type: "box", size: [10, -1, 10] }]), /above 0/],
    [spec([{ type: "box", size: [10, 1e9, 10] }]), /at most 10000/],
    [spec([{ type: "box", size: [10, 10, 10], position: [0, "x", 0] }]), /must be a number/],
    [spec([{ type: "cylinder", radius: 5, height: 5, segments: 2 }]), /whole number from 3 to 256/],
    [spec([{ type: "cylinder", radius: 5, height: 5, segments: 1.5 }]), /whole number/],
    [spec([{ type: "torus", majorRadius: 5, minorRadius: 6 }]), /smaller than majorRadius/],
    [spec([{ type: "ring", outerRadius: 5, innerRadius: 5, height: 2 }]), /innerRadius \(the hole\) must be smaller than outerRadius\. For a solid disc with no hole, use a cylinder\./],
    [spec([{ type: "ring", outerRadius: 5, innerRadius: 0, height: 2 }]), /innerRadius must be a number above 0/],
    [spec([{ type: "ring", outerRadius: 5, innerRadius: 2 }]), /height must be a number above 0/],
    [spec([{ type: "revolve", profile: [[0, 5], [55, 5]] }]), /profile encloses no area, so it adds no solid\. A revolve profile is the outline of the cross-section, closed through the axis/],
    [spec([{ type: "revolve", profile: [[10, 0], [20, 0], [30, 0]] }]), /profile encloses no area/],
    [spec([{ type: "revolve", profile: [[0, 0], [0, 5]] }]), /reach out from the axis/],
    [spec([{ type: "revolve", profile: [[-1, 0], [5, 5]] }]), /radius must be 0 or more/],
    [spec([{ type: "box", size: [1, 1, 1], __proto__: { polluted: true } }]), null],
    [spec(Array.from({ length: MODEL_SPEC_LIMITS.maxParts + 1 }, () => ({ type: "box", size: [1, 1, 1] }))), /more than 64 parts/],
    [spec([{ type: "sphere", radius: 5, segments: 256, rings: 256 }]), /more than 16000 triangles/],
  ];
  for (const [input, why] of bad) {
    if (why === null) { assert.doesNotThrow(() => validateModelSpec(input)); assert.equal({}.polluted, undefined, "no prototype pollution"); continue; }
    assert.throws(() => generateStl(input), (error) => error instanceof ModelSpecError && why.test(error.message), String(why));
  }
});

const file = (path, content) => `<<<FILE path="${path}">>>\n${content}\n<<<END FILE>>>`;

test("a Build reply with model.json: the description is kept, the STL is generated and becomes the entry", () => {
  const reply = ["A 120 mm dinner plate.", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", JSON.stringify(PLATE, null, 2)), file("README.md", "120 x 120 x 12 mm")].join("\n");
  const out = extractBuildArtifact(reply);
  assert.equal(out.status, "files");
  assert.equal(out.entry, "model.stl");
  assert.deepEqual(out.files.map((f) => f.path), ["model.json", "model.stl", "README.md"].sort((a, b) => a.localeCompare(b)));
  const stl = out.files.find((f) => f.path === "model.stl");
  assert.equal(stl.type, "model/stl");
  assert.equal(stl.content, generateStl(PLATE).stl, "byte for byte the generated STL");
  assert.equal(out.totalBytes, out.files.reduce((sum, f) => sum + f.bytes, 0));
  // A named description: plate.model.json -> plate.stl.
  const named = extractBuildArtifact(["x", '<<<PROJECT kind="model" entry="plate.model.json">>>', file("plate.model.json", JSON.stringify(PLATE))].join("\n"));
  assert.equal(named.entry, "plate.stl");
});

test("a Build reply with a broken description, or one that also writes the STL by hand, is not saved", () => {
  const broken = extractBuildArtifact(["x", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", "{ not json")].join("\n"));
  assert.equal(broken.status, "invalid");
  // Where the JSON breaks is said, for the one repair attempt (2026-11-23); the reply is still refused whole.
  assert.match(broken.problem, /model\.json: The model description is not valid JSON \(line 1, column \d+\)\. The model was not saved\./);
  assert.equal(broken.code, "model_json_syntax");
  const invalid = extractBuildArtifact(["x", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", JSON.stringify(spec([{ type: "box", size: [0, 1, 1] }])))].join("\n"));
  assert.match(invalid.problem, /size\[0\] must be a number above 0/);
  const both = extractBuildArtifact(["x", '<<<PROJECT kind="model" entry="model.json">>>', file("model.json", JSON.stringify(PLATE)), file("model.stl", "solid x\nendsolid x")].join("\n"));
  assert.equal(both.status, "invalid");
});

// ---- Actionable repair feedback for malformed JSON (2026-11-23, second real-model run) ---------------------------------------------------

const RUN2_MODEL_JSON = readFileSync(new URL("./fixtures/build-smoke-2026-11-23-run2/A-model.json", import.meta.url), "utf8");

test("the second run's exact model.json (missing only its final brace) is diagnosed as an unclosed object, and is never repaired by the server", () => {
  assert.equal(RUN2_MODEL_JSON.length, 218);
  assert.ok(RUN2_MODEL_JSON.endsWith("[0, 4]]}]"), "the fixture is the original malformed text");
  assert.throws(() => JSON.parse(RUN2_MODEL_JSON));
  assert.deepEqual(diagnoseJsonStructure(RUN2_MODEL_JSON, (() => { try { JSON.parse(RUN2_MODEL_JSON); } catch (e) { return e; } })()).kind, "unclosed");
  assert.throws(() => parseModelSpec(RUN2_MODEL_JSON), (error) => {
    assert.equal(error.message, "The model description is not valid JSON: it ended with an unclosed object (opened at line 1, column 1). Return the complete corrected file, including its closing brace.");
    return true;
  }, "nothing is appended: the text is still refused");
});

const why = (text) => { try { parseModelSpec(text); return "parsed"; } catch (error) { return error.message; } };

test("each structural cause gets its own instruction; braces, brackets and escaped quotes inside strings do not confuse it", () => {
  assert.match(why('{"name": "a { [ \\" } ]", "parts": [{"type": "box", "size": [1, 2, 3]}'), /ended with 2 unclosed objects or arrays \(the innermost, an array, opened at line 1, column 35\)\. Return the complete corrected file, closing every one of them\.$/);
  assert.match(why('{"name": "}]}]", "parts": ['), /ended with 2 unclosed objects or arrays/, "closers inside a string are ignored");
  assert.match(why('{"name": "Coaster", "parts": [{"type": "cylinder", "name": "rim'), /ended inside a string that was never closed \(its opening quote is at line 1, column 60\)\. Return the complete corrected file, with that string closed\.$/);
  assert.match(why('{"name": "a \\"quoted\\" word'), /ended inside a string that was never closed \(its opening quote is at line 1, column 10\)/, "an escaped quote does not end a string");
  assert.match(why('{"parts": [{"type": "box", "size": [1, 2, 3]}}'), /has a closing "}" at line 1, column 46 where "]" was expected \(to close what opened at line 1, column 11\)/);
  assert.match(why('{"parts": []}}'), /has an extra closing "}" at line 1, column 14, after the description was already complete/);
});

test("other malformed JSON, or ambiguous evidence, keeps the plain fallback: where the parser stopped, and no guessed cause", () => {
  assert.equal(why('{"parts": [] "name": "x"}'), "The model description is not valid JSON (line 1, column 14).");
  assert.equal(why('{"a": 1 2, "b": [}'), "The model description is not valid JSON (line 1, column 9).", "an earlier error is reported, not the later mismatch");
  assert.equal(why('{"parts": [1, 2,'), "The model description is not valid JSON (it ended before it was complete).", "closing it would not make it valid, so no cause is named");
  assert.match(why('{"radius": 100 / 2}'), /^The model description is not valid JSON \(line 1, column \d+\): write plain numbers, not sums such as 100 \/ 2\.$/);
  for (const text of ['{"parts": [] "name": "x"}', '{"parts": [1, 2,']) assert.doesNotMatch(why(text), /unclosed|never closed|was expected|extra closing/);
});

// ---- Rings, and revolve profiles that enclose nothing (2026-11-23) ------------------------------------------------------------------------

test("a raised rim is a plate plus a ring, at any size: the measured centre is the base and the measured rise is the ring", async () => {
  const { measureRound, raisedRim } = await import("../src/build/model-geometry.js");
  for (const [R, base, width, rise] of [[50, 4, 3, 2], [55, 5, 3, 2], [40, 3, 4, 1.5], [75, 6, 5, 10], [20, 2, 0.8, 0.6], [150, 8, 2, 4]]) {
    const out = generateStl(spec([{ type: "cylinder", radius: R, height: base }, { type: "ring", outerRadius: R, innerRadius: R - width, height: rise, position: [0, 0, base] }]));
    readModel(out.stl, "model.stl");
    const m = measureRound(out.stl);
    assert.deepEqual([m.diameter[0], m.centreThickness, m.rimRise, m.centreFlat], [R * 2, base, rise, true], `R ${R}, base ${base}, rim ${width} x ${rise}`);
    assert.equal(raisedRim(out.stl).present, true);
  }
  // A rim lower than the threshold is not counted as a raised rim.
  const shallow = generateStl(spec([{ type: "cylinder", radius: 50, height: 4 }, { type: "ring", outerRadius: 50, innerRadius: 47, height: 0.3, position: [0, 0, 4] }]));
  assert.equal(raisedRim(shallow.stl).present, false);
});

test("a ring on its own is a washer: a hole straight through its centre, measured on the geometry", async () => {
  const { centreHole } = await import("../src/build/model-geometry.js");
  const washer = generateStl(spec([{ type: "ring", outerRadius: 15, innerRadius: 5, height: 2 }]));
  readModel(washer.stl, "washer.stl");
  assert.deepEqual(centreHole(washer.stl), { checked: true, present: true });
  assert.deepEqual(centreHole(generateStl(spec([{ type: "cylinder", radius: 15, height: 2 }])).stl), { checked: true, present: false }, "a disc has no hole");
  assert.deepEqual(centreHole(generateStl(spec([{ type: "box", size: [30, 10, 2] }])).stl), { checked: false }, "not round: nothing is claimed");
});

test("valid revolve profiles keep their meaning (closed through the axis); only a profile that encloses no area is refused", async () => {
  const { raisedRim } = await import("../src/build/model-geometry.js");
  // The third real-model run's profile: valid, and still a solid layer over the plate, exactly as before; it simply has no rim.
  const run3 = generateStl(spec([{ type: "cylinder", radius: 50, height: 4 }, { type: "revolve", profile: [[0, 4], [50, 4], [50, 6], [47, 6]], segments: 32 }]));
  assert.deepEqual(run3.size, [100, 100, 6]);
  assert.equal(raisedRim(run3.stl).present, false);
  // A stepped profile that outlines the cross-section is a real rim.
  const stepped = generateStl(spec([{ type: "revolve", profile: [[0, 0], [50, 0], [50, 6], [47, 6], [47, 4], [0, 4]] }]));
  assert.equal(raisedRim(stepped.stl).present, true);
  // A profile written either way round is the same solid; a single line is refused.
  const reversed = generateStl(spec([{ type: "revolve", profile: [[0, 4], [47, 4], [47, 6], [50, 6], [50, 0], [0, 0]] }]));
  assert.equal(solidity(reversed.stl).open, 0);
  assert.throws(() => validateModelSpec(spec([{ type: "revolve", profile: [[0, 5], [55, 5]] }])), /encloses no area/);
});
