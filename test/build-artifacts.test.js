// Build's file protocol (src/build/artifacts.js) and the streamed view of it (frontend/src/build-stream.js). Synthetic replies only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ARTIFACT_LIMITS, BUILD_PROTOCOL_INSTRUCTION, MODEL_SAVED_CAVEAT, buildFailureReply, deliverableInstruction, extractBuildArtifact, mergeCarriedFiles, modelSavedReply,
  requestedBuildDeliverable, safeProjectPath, specsEquivalent, stlBoundsMm, unsupportedFeatureNotices,
  BUILD_SAVE_GRACE_MS, BUILD_SAVE_STATUS_UNKNOWN_REPLY, THROUGH_HOLE_NOTICE, buildSavingReply, reconcileBuildReply,
} from "../src/build/artifacts.js";
import { generateStl } from "../src/build/model-spec.js";
import { measureRound } from "../src/build/model-geometry.js";
import { visibleBuildStream } from "../frontend/src/build-stream.js";

const file = (path, content) => `<<<FILE path="${path}">>>\n${content}\n<<<END FILE>>>`;
const project = (files, { kind = "web", entry = "index.html", before = "I made a simple page.", after = "" } = {}) =>
  [before, `<<<PROJECT kind="${kind}" entry="${entry}">>>`, ...files, after].filter(Boolean).join("\n");

test("a complete project is read as files, and the summary the person sees has none of their contents", () => {
  const reply = project([file("index.html", "<!doctype html><title>Hi</title><script src=\"app.js\"></script>"), file("app.js", "console.log('hi');"), file("css/style.css", "body{margin:0}")]);
  const out = extractBuildArtifact(reply);
  assert.equal(out.status, "files");
  assert.equal(out.kind, "web");
  assert.equal(out.entry, "index.html");
  assert.deepEqual(out.files.map((f) => f.path), ["app.js", "css/style.css", "index.html"]);
  assert.equal(out.files.find((f) => f.path === "app.js").content, "console.log('hi');");
  assert.equal(out.reply, "I made a simple page.");
  assert.doesNotMatch(out.reply, /<<<|console\.log|doctype/);
  assert.equal(out.totalBytes, out.files.reduce((sum, f) => sum + f.bytes, 0));
});

test("a reply without markers is just a reply (a question, an explanation)", () => {
  const out = extractBuildArtifact("Who is the habit tracker for, and should it work offline?");
  assert.deepEqual(out, { status: "none", reply: "Who is the habit tracker for, and should it work offline?" });
});

test("a cut-off reply, a file without its end, or a missing project line is refused whole", () => {
  const good = project([file("index.html", "<p>ok</p>")]);
  assert.equal(extractBuildArtifact(good, { cutOff: true }).status, "invalid", "cut off by the length limit");
  assert.match(extractBuildArtifact(good, { cutOff: true }).problem, /cut off/);
  const unfinished = project([`<<<FILE path="index.html">>>\n<p>half`]);
  assert.match(extractBuildArtifact(unfinished).problem, /middle of a file/);
  assert.match(extractBuildArtifact(`Here.\n${file("index.html", "<p/>")}`).problem, /project line/);
  for (const bad of [unfinished]) assert.doesNotMatch(extractBuildArtifact(bad).reply, /<p>half/);
});

test("unsafe or unsupported paths, duplicates, unknown kinds and missing entries are refused", () => {
  for (const path of ["../secret.txt", "/etc/passwd", "C:/x.js", "a\\b.js", "a/../b.js", "./x.js", "a//b.js", ".env", "a/.git/config", "x".repeat(200) + ".js", "a/b/c/d/e/f/g.js"]) {
    assert.equal(safeProjectPath(path), null, path);
    assert.equal(extractBuildArtifact(project([file("index.html", "<p/>"), file(path, "x")])).status, "invalid", path);
  }
  assert.equal(extractBuildArtifact(project([file("index.html", "a"), file("INDEX.html", "b")])).status, "invalid", "a duplicate, ignoring case");
  assert.match(extractBuildArtifact(project([file("index.html", "a"), file("app.exe", "MZ")])).problem, /not a file type/);
  assert.match(extractBuildArtifact(project([file("index.html", "a")], { kind: "python" })).problem, /not a project type/);
  assert.match(extractBuildArtifact(project([file("main.js", "a")])).problem, /entry file/);
  assert.equal(safeProjectPath("src/components/App.jsx"), "src/components/App.jsx");
  assert.equal(safeProjectPath(".gitignore"), ".gitignore");
});

test("size and count limits are enforced on the whole set", () => {
  const big = "x".repeat(ARTIFACT_LIMITS.maxFileBytes + 1);
  assert.match(extractBuildArtifact(project([file("index.html", big)])).problem, /larger than/);
  const many = Array.from({ length: ARTIFACT_LIMITS.maxFiles + 1 }, (_, i) => file(i ? `f${i}.js` : "index.html", "x"));
  assert.match(extractBuildArtifact(project(many)).problem, /Build keeps up to/);
  const total = Array.from({ length: 4 }, (_, i) => file(i ? `f${i}.js` : "index.html", "y".repeat(ARTIFACT_LIMITS.maxFileBytes - 10)));
  assert.match(extractBuildArtifact(project(total)).problem, /The project is larger than/);
});

test("while it streams, Build shows a labelled draft and progress per file, never the raw files and never that anything was saved", () => {
  const partial = `I've made your timer.\n<<<PROJECT kind="web" entry="index.html">>>\n<<<FILE path="index.html">>>\n<!doctype html>\n<<<END FILE>>>\n<<<FILE path="app.js">>>\nconst secret = 1`;
  const shown = visibleBuildStream(partial);
  // 2026-11-23: the model's summary is written before the files are checked, so it is shown only under the draft label.
  assert.ok(shown.startsWith("_Draft, not saved yet._"), "the words so far are labelled a draft");
  assert.match(shown, /I've made your timer\./);
  assert.match(shown, /Drafted index\.html/);
  assert.match(shown, /Drafting app\.js…/);
  assert.doesNotMatch(shown, /doctype|const secret|<<</);
  assert.doesNotMatch(shown, /Wrote|Writing/, "no line says a file was written");
  const finished = visibleBuildStream(`Done.\n<<<PROJECT kind="web" entry="index.html">>>\n<<<FILE path="index.html">>>\n<p>x</p>\n<<<END FILE>>>`);
  assert.match(finished, /Checking the files before saving…_$/);
  assert.equal(visibleBuildStream("<<<FI"), "_Working on the project…_", "nothing is shown as an answer before there are words");
  assert.doesNotMatch(visibleBuildStream("Almost there <<<FI"), /<<</, "a marker still arriving is held back");
});

// ---- What was asked for, lettering, carried files (2026-11-23) ------------------------------------------------------------------------

test("lettering is read from the person's words, in every phrasing seen so far, and not from edits that merely mention a name or a rim", () => {
  for (const asked of [
    "Hinduism inspired design for a circular coaster, with the name Haripriya on it, make a md file", "Put the name Haripriya on it in raised letters",
    "Put Haripriya on it", "write \"Asha\" on the lid", "engrave my initials on the lid", "add a label on the front", "emboss a monogram",
  ]) assert.equal(requestedBuildDeliverable(asked).lettering, true, asked);
  for (const notAsked of [
    "Make it 110 mm across", "Add a raised rim around the edge", "put a rim on it", "Call it Haripriya coaster in the README", "a coaster for my dad named Sam",
    "make a letter opener", "write the readme as markdown", "add a lid on it",
  ]) assert.equal(requestedBuildDeliverable(notAsked).lettering, false, notAsked);
  // A Markdown-only request is not held to 3D rules; a 3D request or an edit of one is told lettering is not supported.
  assert.doesNotMatch(deliverableInstruction(requestedBuildDeliverable("with the name Haripriya on it, make a md file")), /cannot be modelled/);
  assert.match(deliverableInstruction(requestedBuildDeliverable("Put Haripriya on it in raised letters")), /That cannot be modelled yet/);
  assert.match(deliverableInstruction(requestedBuildDeliverable("a 3d coaster with the name Haripriya on it and a markdown readme")), /Markdown \(\.md\) file[\s\S]*cannot be modelled yet/);
});

test("two 3D descriptions are the same object when their parts and units match; a new name or unreadable text is not a shape change", () => {
  const spec = (name, radius) => JSON.stringify({ format: "vibhavgpt-model/1", name, units: "mm", parts: [{ type: "cylinder", radius, height: 4 }] });
  assert.equal(specsEquivalent(spec("A", 50), spec("Renamed", 50)), true);
  assert.equal(specsEquivalent(spec("A", 50), spec("A", 55)), false);
  assert.equal(specsEquivalent(spec("A", 50), "```json\n" + spec("A", 50) + "\n```"), true, "the same tolerance as saving");
  assert.equal(specsEquivalent(spec("A", 50), "{nope"), false);
});

test("carried files are added back unless written, and a merged set over the limits is refused whole", () => {
  const written = extractBuildArtifact(project([file("index.html", "<p>x</p>")]));
  const carry = [{ path: "package-lock.json", content: "{}", bytes: 2, type: "application/json" }, { path: "index.html", content: "old", bytes: 3, type: "text/html" }];
  const merged = mergeCarriedFiles(written, carry);
  assert.deepEqual(merged.files.map((f) => f.path), ["index.html", "package-lock.json"], "a carried file the reply wrote is not duplicated");
  assert.equal(merged.files.find((f) => f.path === "index.html").content, "<p>x</p>", "the reply's version wins");
  assert.equal(merged.totalBytes, written.totalBytes + 2);
  const big = [{ path: "dist/a.js", content: "", bytes: ARTIFACT_LIMITS.maxTotalBytes, type: "text/javascript" }];
  const refused = mergeCarriedFiles(written, big);
  assert.deepEqual([refused.status, refused.code], ["invalid", "too_large"]);
  assert.equal(mergeCarriedFiles({ status: "invalid" }, carry).status, "invalid", "only a valid set is merged");
  assert.equal(mergeCarriedFiles(written, []), written);
});

test("failure replies are plain words, never parser text; a full storage or a cut-off reply is not told to ask again more simply", () => {
  const raw = "model.json: The model description is not valid JSON (line 8, column 21). The model was not saved.";
  const syntax = buildFailureReply(raw, { code: "model_json_syntax", previousRevision: 2, repaired: true });
  assert.match(syntax, /^I couldn't save this build: the 3D design came back in a form VibhavOS couldn't read\. VibhavOS tried once more/);
  assert.doesNotMatch(syntax, /model\.json|line 8|column|JSON/);
  assert.match(syntax, /Version 2 of your project is unchanged\. You can ask for a simpler version/);
  assert.doesNotMatch(buildFailureReply("Your file storage is full.", { code: "storage-limit" }), /simpler version/);
  assert.doesNotMatch(buildFailureReply("The reply was cut off before it finished, so the files were not saved.", { code: "cut_off" }), /simpler version/);
  assert.match(buildFailureReply("x", { code: "build_stale", currentRevision: 7, previousRevision: 5 }), /it is now at version 7\), so nothing was overwritten/);
});

// ---- A saved 3D model's reply: measured bounds, no unverified claims (2026-11-23) -------------------------------------------------------

test("bounds come from the STL's vertices, converted to millimetres; anything unreadable gives no bounds rather than a wrong one", () => {
  const stl = generateStl({ format: "vibhavgpt-model/1", units: "mm", parts: [{ type: "box", size: [20, 30, 5] }] }).stl;
  assert.deepEqual(stlBoundsMm(stl).map((v) => Math.round(v * 1e6) / 1e6), [20, 30, 5]);
  assert.deepEqual(stlBoundsMm(stl, "in").map((v) => Math.round(v * 1e3) / 1e3), [508, 762, 127]);
  assert.equal(stlBoundsMm("solid x\nendsolid x"), null);
  assert.equal(stlBoundsMm("solid x\n vertex 1 nope 3\nendsolid x"), null);
});

test("a saved model's reply is VibhavGPT's: save line, measured bounds, what they do not mean, any limitation, and nothing else", () => {
  const spec = JSON.stringify({ format: "vibhavgpt-model/1", units: "mm", parts: [{ type: "cylinder", radius: 50, height: 4 }] });
  const files = extractBuildArtifact(project([file("model.json", spec), file("README.md", "# x")], { kind: "model", entry: "model.json", before: "I added a raised rim 6 mm high." })).files;
  const reply = modelSavedReply({ revision: 3, entry: "model.stl", files });
  assert.equal(reply.split("\n\n")[0], "3D model saved as version 3 (model.json, model.stl, README.md).");
  assert.equal(reply.split("\n\n")[1], "Saved model bounds: 100 × 100 × 4 mm.");
  assert.equal(reply.split("\n\n")[2], MODEL_SAVED_CAVEAT);
  assert.match(MODEL_SAVED_CAVEAT, /not its thickness, rim height or any other feature, and not a check that it prints/);
  assert.match(MODEL_SAVED_CAVEAT, /does not verify that every feature you asked for is in the model/);
  assert.doesNotMatch(reply, /raised rim 6 mm/);
  assert.doesNotMatch(reply, /Lettering/);
  assert.match(modelSavedReply({ revision: 1, entry: "model.stl", files, notices: unsupportedFeatureNotices({ lettering: true }) }), /Lettering was not added[\s\S]*Open model\.stl in the project panel/);
  // Two models in one project: each labelled with its file.
  const lid = JSON.stringify({ format: "vibhavgpt-model/1", units: "mm", parts: [{ type: "box", size: [10, 10, 2] }] });
  const two = extractBuildArtifact(project([file("model.json", spec), file("lid.model.json", lid)], { kind: "model", entry: "model.json" })).files;
  const both = modelSavedReply({ revision: 1, entry: "model.stl", files: two });
  assert.match(both, /Saved model bounds \(model\.stl\): 100 × 100 × 4 mm\./);
  assert.match(both, /Saved model bounds \(lid\.stl\): 10 × 10 × 2 mm\./);
});

test("the 3D guidance explains that parts only add; its rim example is a plate plus a ring, and it builds a real raised rim", () => {
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /parts are only ever added, never subtracted/);
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /stacking a second cylinder on a plate \(that is a raised solid disc, not a rim\)/);
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /A revolve profile is always closed through the axis/);
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /a profile that only climbs the outside is a solid layer, not a rim, and one that encloses no area is refused/);
  assert.match(BUILD_PROTOCOL_INSTRUCTION, /A washer or a flat-sided ring is a ring on its own\. Cutting a hole out of a part is not supported, so any other hole \(off-centre, square, through a box\) cannot be made/);
  // The example is exactly what it says, measured on what it generates.
  const example = JSON.parse(BUILD_PROTOCOL_INSTRUCTION.match(/\[\{"type": "cylinder", "radius": 50, "height": 4\}, \{"type": "ring"[^\]]*\]\}\]/)[0]);
  const built = generateStl({ format: "vibhavgpt-model/1", units: "mm", parts: example });
  assert.deepEqual(built.size, [100, 100, 6]);
  const m = measureRound(built.stl);
  assert.deepEqual([m.centreThickness, m.rimRise, m.centreFlat], [4, 2, true], "a 4 mm base with a rim rising 2 mm around a flat centre");
});
// ---- Unsupported holes, and the saving placeholder (2026-11-23) --------------------------------------------------------------------------

test("holes are read from the person's words: a centre hole (washer, spacer, flat-sided ring) is supported and checked; any other hole is not; phrase-based", () => {
  for (const asked of [
    "Make a 3D printable washer, 30 mm across", "a coaster with a hole through the middle", "a spacer with a 5 mm inner diameter", "a flat-sided ring 20 mm across",
    "a bushing for a 8 mm shaft", "a hole in the centre", "a 40 mm disc with a centre hole",
  ]) {
    assert.equal(requestedBuildDeliverable(asked).centreHole, true, asked);
    assert.equal(requestedBuildDeliverable(asked).throughHole, false, `${asked}: a centre hole is supported, not an unsupported hole`);
  }
  for (const asked of ["Add a keyring hole near the edge", "drill two holes for screws", "add a through-hole for an M3 bolt", "put a mounting hole in each corner", "a box with holes in each corner"]) {
    assert.equal(requestedBuildDeliverable(asked).throughHole, true, asked);
    assert.equal(requestedBuildDeliverable(asked).centreHole, false, asked);
  }
  for (const notAsked of [
    "Make a cup 80 mm tall", "a bowl with a hollow inside", "a coaster with a recessed centre", "a ring-shaped rim", "make a donut", "a torus 50 mm across",
    "Make it 110 mm across", "fix the holes in my argument in the README",
  ]) {
    assert.equal(requestedBuildDeliverable(notAsked).throughHole, false, notAsked);
    assert.equal(requestedBuildDeliverable(notAsked).centreHole, false, notAsked);
  }
  assert.match(deliverableInstruction(requestedBuildDeliverable("make a washer")), /Build that part as a ring: outerRadius and innerRadius \(the hole's radius\), never as a solid cylinder/);
  assert.match(deliverableInstruction(requestedBuildDeliverable("add a keyring hole")), /Do not fill it in with a solid part or present the shape as having it/i);
  assert.equal(deliverableInstruction(requestedBuildDeliverable("write a markdown file about washers")), "This request asks for a Markdown (.md) file: answer with kind \"document\" and a .md entry. Do not make a 3D model or an app unless asked.", "a document about washers is not held to 3D rules");
  assert.deepEqual(unsupportedFeatureNotices({ lettering: true, throughHole: true }).map((n) => n.slice(0, 20)), ["Lettering was not ad", "Cutting holes out of"]);
});

test("rims are read from the person's words, and a removal is not a request; a kept rim is asked for in the turn's instruction", () => {
  for (const asked of ["a coaster with a raised rim", "Make a tray with a 3 mm lip", "add a rim", "keep the rim and make it taller", "a plate with a raised edge"]) assert.equal(requestedBuildDeliverable(asked).rim, true, asked);
  for (const notAsked of ["Make it 110 mm across and 5 mm thick", "a hat with a brim", "trim the edges in the README", "remove the rim", "make it without a lip", "get rid of the raised rim"]) assert.equal(requestedBuildDeliverable(notAsked).rim, false, notAsked);
  assert.equal(requestedBuildDeliverable("remove the rim").rimRemoval, true);
  assert.match(deliverableInstruction(requestedBuildDeliverable("a coaster with a raised rim")), /The request includes a raised rim\. Build the rim as a ring part on top of the base at its edge/);
  assert.match(deliverableInstruction(requestedBuildDeliverable("Make it 110 mm across"), { rimKept: true }), /^The current model has a raised rim and the person did not ask to remove it: keep it\. Build the rim as a ring part/);
  assert.equal(deliverableInstruction(requestedBuildDeliverable("Make it 110 mm across")), null, "no rim line without a reason");
});
test("the saving placeholder is shown as saving, then as an unknown status (never as failed or saved); other replies are untouched", () => {
  const now = Date.parse("2026-11-23T12:00:00Z");
  const fresh = new Date(now - 30_000), stale = new Date(now - BUILD_SAVE_GRACE_MS - 1);
  assert.equal(reconcileBuildReply("Saving the 3D model…", fresh, now), "Saving the 3D model…");
  for (const placeholder of ["Saving the 3D model…", "Saving the document…", "Saving the project…"]) assert.equal(reconcileBuildReply(placeholder, stale, now), BUILD_SAVE_STATUS_UNKNOWN_REPLY);
  // Age proves nothing about the outcome: the long-pending text claims neither failure nor success.
  assert.equal(BUILD_SAVE_STATUS_UNKNOWN_REPLY, "The final status of this build is unavailable. Check the project's saved versions before trying again.");
  assert.doesNotMatch(BUILD_SAVE_STATUS_UNKNOWN_REPLY, /not saved|no (new )?version|failed|was saved|unchanged/i);
  // The hole notice states capability, never what the saved object does or does not contain.
  assert.match(THROUGH_HOLE_NOTICE, /^Cutting holes out of existing parts is not supported[\s\S]*The requested hole has not been verified in this model/);
  assert.match(THROUGH_HOLE_NOTICE, /the only holes the 3D generator makes are the middle of a ring \(a washer or flat-sided ring\) and of a torus/);
  assert.doesNotMatch(THROUGH_HOLE_NOTICE, /has no hole|was not made|no hole through it/);
  assert.equal(reconcileBuildReply("Saving the 3D model… and more", stale, now), "Saving the 3D model… and more", "only the exact placeholder");
  assert.equal(reconcileBuildReply("3D model saved as version 1.", stale, now), "3D model saved as version 1.");
  assert.equal(buildSavingReply("react"), "Saving the project…");
});
