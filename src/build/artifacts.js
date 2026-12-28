// Build's project files (owner request, 2026-11-15): Tecton writes real files, not code for the person to copy by hand.
//
// The file protocol. Tecton's endpoint takes no tools, so files are not tool calls: Tecton writes them in its reply between fixed markers,
// and the server reads them only after the reply has completed:
//
//   <<<PROJECT kind="web" entry="index.html">>>
//   <<<FILE path="index.html">>>
//   ...the file's full contents...
//   <<<END FILE>>>
//
// Everything outside the markers is the short summary the person sees. The files are checked as one set before anything is stored: a
// reply cut off by the length limit, a file without its end marker, a path that is not a plain relative path, a duplicate, an unsupported
// type, or a set over the size or count limits is refused as a whole, and the previous good version stays. Contents are stored and served
// as data only: never run on the server, never served as a page from the app's origin.

import { ModelError, isModelPath, readModel } from "../../frontend/src/model3d.js";
import { ModelSpecError, generateStl, parseModelSpec, validateModelSpec } from "./model-spec.js";
import { centreHole, raisedRim } from "./model-geometry.js";

// A 3D model described as JSON (src/build/model-spec.js): "model.json" or "<name>.model.json".
export const isModelSpecPath = (path) => /(?:^|\/)(?:[^/]+\.)?model\.json$/i.test(String(path));

export const ARTIFACT_LIMITS = Object.freeze({
  maxFiles: 40,
  maxFileBytes: 200 * 1024,
  maxTotalBytes: 600 * 1024,
  maxPathLength: 160,
  maxDepth: 6,
  keepRevisions: 20,
});

// "model": a 3D object, written as an ASCII STL or OBJ file (frontend/src/model3d.js), which is itself the export.
// "document" (2026-11-23): written files such as a Markdown document, saved and downloaded as they are, shown as text, never run.
export const ARTIFACT_KINDS = Object.freeze(["web", "react", "model", "document"]);
const DOCUMENT_ENTRY = /.(?:md|markdown|txt)$/i;
const DOCUMENT_TYPES = new Set(["text/markdown", "text/plain", "text/csv", "application/json"]);

// Text files only, by extension. A React project's sources are kept as written (JSX is not run here).
const TEXT_TYPES = Object.freeze({
  ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".cjs": "text/javascript",
  ".jsx": "text/jsx", ".ts": "text/typescript", ".tsx": "text/tsx", ".json": "application/json", ".md": "text/markdown", ".txt": "text/plain",
  ".svg": "image/svg+xml", ".csv": "text/csv", ".markdown": "text/markdown", ".xml": "application/xml", ".webmanifest": "application/manifest+json",
  ".stl": "model/stl", ".obj": "model/obj",
});
const DOTFILES = new Set([".gitignore", ".editorconfig", ".prettierrc", ".nvmrc"]);

export function typeForPath(filePath) {
  const name = String(filePath).toLowerCase().split("/").pop();
  if (DOTFILES.has(name)) return "text/plain";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? TEXT_TYPES[name.slice(dot)] ?? null : null;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A plain relative path inside the project, or null. No "..", no absolute or drive paths, no backslashes, no hidden tricks. */
export function safeProjectPath(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.length > ARTIFACT_LIMITS.maxPathLength) return null;
  if (raw.startsWith("/") || raw.includes("\\") || /^[A-Za-z]:/.test(raw) || raw.includes("\0")) return null;
  const segments = raw.split("/");
  if (segments.length > ARTIFACT_LIMITS.maxDepth) return null;
  for (const segment of segments) {
    if (segment === "." || segment === ".." || !segment) return null;
    if (!SEGMENT.test(segment) && !DOTFILES.has(segment.toLowerCase())) return null;
  }
  return segments.join("/");
}

const PROJECT_LINE = /^<<<PROJECT\s+kind="([a-z]+)"\s+entry="([^"]+)">>>[ \t]*$/m;
const FILE_OPEN = /^<<<FILE\s+path="([^"]+)">>>[ \t]*\r?\n/m;
const FILE_CLOSE = /^<<<END FILE>>>[ \t]*$/m;

/**
 * Reads a completed Build reply. Returns { reply, status, ... }:
 *   status "none"     the reply has no project markers (a question, an explanation): reply is the whole text.
 *   status "files"    a valid set: { kind, entry, files: [{ path, content, bytes, type }], totalBytes }.
 *   status "invalid"  markers were present but the set cannot be accepted: { problem } says why, in plain words, and { code } names the
 *                     kind of failure (for the safe log and for deciding whether one repair attempt is worth it). Nothing is stored.
 * reply never contains file contents.
 * requested.markdown: the person explicitly asked for a Markdown file, so a set without one does not do what was asked.
 */
export function extractBuildArtifact(text, { cutOff = false, requested = {}, report, expect = {} } = {}) {
  const source = String(text ?? "");
  const hasMarkers = PROJECT_LINE.test(source) || FILE_OPEN.test(source);
  if (!hasMarkers) return { status: "none", reply: source.trim() };

  const files = [];
  let rest = source;
  let summary = "";
  let problem = null;
  const project = source.match(PROJECT_LINE);
  // Walk the file blocks in order; text between them is part of the summary.
  for (;;) {
    const open = rest.match(FILE_OPEN);
    if (!open) { summary += rest; break; }
    summary += rest.slice(0, open.index);
    const bodyStart = open.index + open[0].length;
    const after = rest.slice(bodyStart);
    const close = after.match(FILE_CLOSE);
    if (!close) { problem = "The reply ended in the middle of a file, so the files were not saved."; break; }
    files.push({ rawPath: open[1], content: after.slice(0, close.index).replace(/\r?\n$/, "") });
    rest = after.slice(close.index + close[0].length);
  }
  const reply = summary.replace(PROJECT_LINE, "").replace(/\n{3,}/g, "\n\n").trim();
  const fail = (why, code) => ({ status: "invalid", reply, problem: why, code });

  if (cutOff) return fail("The reply was cut off before it finished, so the files were not saved.", "cut_off");
  if (problem) return fail(problem, "unterminated_file");
  if (!project) return fail("The files came without their project line, so they were not saved.", "missing_project_line");
  const kind = project[1];
  if (!ARTIFACT_KINDS.includes(kind)) return fail(`"${kind}" is not a project type Build can save yet.`, "unsupported_kind");
  if (!files.length) return fail("The project had no files, so nothing was saved.", "no_files");
  if (files.length > ARTIFACT_LIMITS.maxFiles) return fail(`The project had ${files.length} files; Build keeps up to ${ARTIFACT_LIMITS.maxFiles}.`, "too_large");

  const seen = new Set();
  const accepted = [];
  let totalBytes = 0;
  for (const file of files) {
    const filePath = safeProjectPath(file.rawPath);
    if (!filePath) return fail(`"${String(file.rawPath).slice(0, 80)}" is not a file path Build can save.`, "bad_path");
    const key = filePath.toLowerCase();
    if (seen.has(key)) return fail(`${filePath} appeared twice.`, "duplicate_file");
    seen.add(key);
    const type = typeForPath(filePath);
    if (!type) return fail(`${filePath} is not a file type Build can save (text files only, for now).`, "bad_type");
    if (kind === "document" && !DOCUMENT_TYPES.has(type)) return fail(`${filePath} cannot be part of a document; a document holds Markdown, text, CSV or JSON files.`, "bad_type");
    // A file that is empty or only whitespace is not a file anyone asked for.
    if (!file.content.trim()) return fail(`${filePath} is empty.`, "empty_file");
    const bytes = Buffer.byteLength(file.content, "utf8");
    if (bytes > ARTIFACT_LIMITS.maxFileBytes) return fail(`${filePath} is larger than ${ARTIFACT_LIMITS.maxFileBytes / 1024} KB.`, "too_large");
    // A 3D model must be real geometry before it is saved: a broken one is refused, never stored as if it were usable.
    if (isModelPath(filePath)) {
      try { readModel(file.content, filePath); } catch (error) { if (error instanceof ModelError) return fail(`${error.message} The model was not saved.`, "model_geometry"); throw error; }
    }
    totalBytes += bytes;
    accepted.push({ path: filePath, content: file.content, bytes, type });
  }
  if (totalBytes > ARTIFACT_LIMITS.maxTotalBytes) return fail(`The project is larger than ${ARTIFACT_LIMITS.maxTotalBytes / 1024} KB.`, "too_large");
  let entry = safeProjectPath(project[2]);
  // A 3D model's entry may name the STL that the server will generate from a description written in this same reply (the saved project's
  // entry is that STL, and an edit is shown it); any other entry must be one of the written files (2026-11-23).
  const generatesEntry = kind === "model" && entry && accepted.some((file) => isModelSpecPath(file.path) && generatedStlPath(file.path).toLowerCase() === entry.toLowerCase());
  if (!entry || (!seen.has(entry.toLowerCase()) && !generatesEntry)) return fail(`The project's entry file (${String(project[2]).slice(0, 80)}) is not among its files.`, "bad_entry");
  if (kind === "document" && !DOCUMENT_ENTRY.test(entry)) return fail(`A document's entry must be a .md or .txt file, not ${entry}.`, "bad_entry");
  if (requested.markdown && !accepted.some((file) => file.type === "text/markdown")) return fail("You asked for a Markdown (.md) file, and none was written.", "missing_markdown");
  // An explicit Markdown request that did not ask for a 3D model is not answered with one (a README beside it does not change that).
  if (requested.markdown && !requested.model && !requested.app && kind === "model") return fail("You asked for a Markdown (.md) file, not a 3D model; write it as a document.", "wrong_deliverable");
  // The 3D helper: a model described as JSON is turned into an STL here, on the server; the STL is generated, never written by the model,
  // and becomes the entry when the description was. Its size has its own cap (MODEL_SPEC_LIMITS), apart from the limits on written files.
  const generatedUnits = new Map();
  if (kind === "model") {
    for (const spec of accepted.filter((file) => isModelSpecPath(file.path))) {
      const stlPath = generatedStlPath(spec.path);
      if (seen.has(stlPath.toLowerCase())) return fail(`${stlPath} is generated from ${spec.path}; write only the description.`, "generated_file_written");
      let generated;
      try { generated = generateStl(parseModelSpec(spec.content, { report: (fixes) => report?.({ event: "build_model_json_tolerated", fixes }) })); } catch (error) {
        if (error instanceof ModelSpecError) return fail(`${spec.path}: ${error.message} The model was not saved.`, /not valid JSON|larger than/.test(error.message) ? "model_json_syntax" : "model_schema");
        throw error;
      }
      readModel(generated.stl, stlPath); // the generated file passes the same check as a written one
      const bytes = Buffer.byteLength(generated.stl, "utf8");
      seen.add(stlPath.toLowerCase());
      accepted.push({ path: stlPath, content: generated.stl, bytes, type: "model/stl" });
      generatedUnits.set(stlPath.toLowerCase(), generated.units);
      totalBytes += bytes;
      if (entry.toLowerCase() === spec.path.toLowerCase()) entry = stlPath;
    }
  }
  if (kind === "model" && !isModelPath(entry)) return fail(`A 3D model's entry must be its model.json description or its .stl or .obj file, not ${entry}.`, "bad_entry");
  // A raised rim asked for (or kept from the previous version) is checked on the generated geometry of the entry, for a round object.
  let rim = null;
  if (kind === "model" && expect.rim && generatedUnits.has(entry.toLowerCase())) {
    const stl = accepted.find((file) => file.path.toLowerCase() === entry.toLowerCase());
    rim = raisedRim(stl.content, MM_PER_UNIT[generatedUnits.get(entry.toLowerCase())] ?? 1);
    if (rim.checked && !rim.present) return fail(rimMissingProblem(stl.path, expect.rim, rim), "rim_missing");
  }
  // A hole through the centre asked for (a washer, a flat-sided ring) is checked the same way.
  let hole = null;
  if (kind === "model" && expect.centreHole && generatedUnits.has(entry.toLowerCase())) {
    const stl = accepted.find((file) => file.path.toLowerCase() === entry.toLowerCase());
    hole = centreHole(stl.content);
    if (hole.checked && !hole.present) {
      return fail(`${stl.path}: a hole through the centre was asked for, but the generated shape is solid there. Parts are only added, so a solid part over the centre fills it. Build that part as a ring: {"type": "ring", "outerRadius": <the outer radius>, "innerRadius": <the hole's radius>, "height": <the thickness>}. The model was not saved.`, "centre_hole_missing");
    }
  }
  accepted.sort((a, b) => a.path.localeCompare(b.path));
  return { status: "files", reply, kind, entry, files: accepted, totalBytes, ...(rim?.checked ? { rim } : {}), ...(hole?.checked ? { hole } : {}) };
}

/** What Tecton is told about the file protocol (appended to its identity in Build). */
export const BUILD_PROTOCOL_INSTRUCTION = [
  "You are in Build, where your files are saved as a real project the person can browse and download.",
  "If an important decision is missing for a substantial new project (what it is for, its main features, its look, phone or desktop first; for 3D, dimensions, units and use), ask at most three short questions and offer to use sensible defaults instead. Never ask about something the person already said. For a clear request or a small change, just do it.",
  "When you create a project, write every file in exactly this format, with nothing else inside the markers:",
  '<<<PROJECT kind="web" entry="index.html">>>',
  '<<<FILE path="index.html">>>',
  "(the file's full contents)",
  "<<<END FILE>>>",
  "When you change an existing project, change only what the request needs and keep everything else working exactly as it is. Prefer targeted edits: an EDIT block replaces text in one file, and can hold several FIND/REPLACE pairs, applied in order. Each FIND is a few whole lines copied exactly from the current file that appear in it only once:",
  '<<<EDIT path="app.js">>>',
  "<<<FIND>>>",
  "(exact lines from the current file)",
  "<<<REPLACE>>>",
  "(what replaces them)",
  "<<<END EDIT>>>",
  'Use a FILE block for a new file or one you rewrite most of, and <<<DELETE path="old.css">>> on its own line to remove a file. Every file you do not mention is kept as it is, so never rewrite files you are not changing. Start the change with the PROJECT line only if the kind or entry changes.',
  'Use kind "web" for plain HTML, CSS and JavaScript (preferred: it runs as it is), or kind "react" only when asked for React; then include package.json and say how to run it.',
  'Use kind "document" when the person asks for a document or a file of writing, such as a Markdown (.md) file, rather than an app or a 3D object: entry is the .md (or .txt) file, for example <<<PROJECT kind="document" entry="notes.md">>>. A request for "a md file" or "a Markdown file" is a document unless they also ask for a 3D model or an app.',
  'For a 3D object (to print, mill or import into a 3D app), use kind "model" with entry "model.json", and describe the object in model.json; never write triangle coordinates yourself: the server builds the STL from the description. model.json is {"format": "vibhavgpt-model/1", "name": "...", "units": "mm", "parts": [...]}. Each part has a "type" and optional "position": [x, y, z] and "rotation": [rx, ry, rz] in degrees. Types: {"type": "box", "size": [x, y, z]} (centred); {"type": "cylinder", "radius": r, "height": h} (base on z = 0); {"type": "cone", "radiusBottom": r1, "radiusTop": r2, "height": h}; {"type": "sphere", "radius": r} (centred); {"type": "torus", "majorRadius": R, "minorRadius": r}; {"type": "ring", "outerRadius": R, "innerRadius": r, "height": h} (base on z = 0, flat-sided, with a round hole of radius r through the middle); {"type": "revolve", "profile": [[radius, z], ...]}, a side profile from the axis outward and back, turned around the Z axis, which suits plates, bowls, cups and vases. Optional "segments" (3 to 256) sets smoothness. Parts that overlap are joined by the slicer: parts are only ever added, never subtracted, so a part placed on or inside another fills that space. A raised rim around a lower centre therefore cannot be made by stacking a second cylinder on a plate (that is a raised solid disc, not a rim). A raised rim or lip is a ring on top of the base at its edge; for example a coaster 100 mm across with a 4 mm base and a rim 3 mm wide rising 2 mm: [{"type": "cylinder", "radius": 50, "height": 4}, {"type": "ring", "outerRadius": 50, "innerRadius": 47, "height": 2, "position": [0, 0, 4]}]. When the size or the base changes, change the ring with it: its outerRadius is the base\x27s radius and its position z is the base\x27s thickness. A revolve profile is always closed through the axis, so it must outline the whole cross-section (out along the bottom, up the outer side, back in along the top); a profile that only climbs the outside is a solid layer, not a rim, and one that encloses no area is refused. A washer or a flat-sided ring is a ring on its own. Cutting a hole out of a part is not supported, so any other hole (off-centre, square, through a box) cannot be made: say so instead of approximating it. Use millimetres unless told otherwise and add a README.md with the size and units. model.json must be plain JSON: no comments, no sums such as 100 / 2 (write the number), no code fences. Text, lettering and engraving cannot be modelled yet: if asked for a name or words on the object, say plainly that the lettering is not in the model and suggest adding it in their slicer or CAD app. Say in the summary that the person should check it in their slicer or CAD app before printing: you did not test it.',
  "Use plain relative paths (letters, digits, dot, dash, underscore, at most six folders deep). Text files only. Up to 40 files and 600 KB in all. No external scripts, fonts or stylesheets from other sites: everything the project needs is in its files. Never invent a link, a repository or a download address.",
  'Photos: never write an image address from another site and never invent one. For a real photo, write stock: and a short description of what it shows, as the image address: <img src="stock:dark blue slim fit jeans" alt="Dark blue slim fit jeans">, background-image: url("stock:denim fabric close up"), or image: "stock:white sneakers" in a script. VibhavOS replaces each one with a real, openly licensed photo and credits it in CREDITS.md (do not write that file). Describe the subject plainly in two to four common words ending with the thing itself ("black leather boots", not "our premium boot in onyx"), and use different descriptions for different products. Icons, logos and illustrations are inline SVG or CSS, never a missing file.',
  "Make it complete and polished, specific to what the person asked for: real names, text, prices and details, never lorem ipsum, never an empty section or a heading with nothing under it. A clear layout with a consistent colour palette, spacing and typography; responsive from phone to desktop; accessible (labels, alt text, contrast, keyboard use).",
  "Every control must work. Buttons and links do something real; navigation goes to the right section; forms check their input and show a result; a cart adds, removes and changes quantities and keeps the item count and the total (with the currency) correct and visible; filters, sorting and search change what is shown. Keep the data (products, prices, items) in one place in the script and render from it. Simulate anything that would need a server (checkout, sign-in, sending a form) in the page with a clear confirmation, and never ask for real payment details.",
  "Outside the markers, write only a short summary (two or three sentences) of what you made or changed, describing only what is in the files. Never claim a feature, motif, text or detail the files do not contain. Do not paste the code outside the markers. Do not say you ran, tested or deployed anything: you did not.",
].join("\n");

// ---- What was asked for, one bounded repair, and truthful replies (2026-11-23) ------------------------------------------------------------

const MARKDOWN_REQUEST = /\bmarkdown\b|\.md\b|\bmd\s+(?:file|document|doc|format|version)\b|\b(?:a|an|the|as)\s+md\b/i;
const MODEL_REQUEST = /\b(?:3d|3-d|stl|obj|printable|3d[- ]print(?:ed|ing)?|slicer|cad|mesh)\b|\bprint\s+(?:it|this|one)\b/i;
const APP_REQUEST = /\b(?:app|website|web\s?page|web\s?site|html|react|game|landing page|dashboard)\b/i;
// Words, a name or initials to appear on an object: lettering, letters, engraving, embossing, "the name X on it".
const LETTERING_REQUEST = /\b(?:lettering|lettered|letters|engrav\w*|emboss\w*|deboss\w*|inscri\w*|monogram\w*|initials)\b|\b(?:name|words?|text|label)\b[^.\n]{0,60}\b(?:on|onto|into|in)\s+(?:it|this|the\s+(?:top|front|face|surface|coaster|plate|disc|disk|base|lid))\b/i;

// "Put Haripriya on it", "write "Asha" on the lid": a verb, a capitalised name (case-sensitive on purpose, so "put a rim on it" is not lettering), then on it.
const LETTERING_NAME = /\b(?:[Pp]ut|[Ww]rite|[Aa]dd|[Pp]lace|[Ss]tamp|[Pp]rint|[Cc]arve|[Ee]tch)\s+(?:the\s+)?(?:(?:name|word|text|letters?)\s+)?["\u201c']?[A-Z][A-Za-z]{2,}["\u201d']?\s+(?:on|onto|into)\s+(?:it|this|that|the\s+(?:top|front|face|surface|coaster|plate|disc|disk|base|lid))\b/;

// A hole through the object. A round hole through the centre of a round part is a ring (model-spec.js), so washers and flat-sided rings are
// supported and not flagged; any other hole cannot be modelled, because parts are only ever added. Read from the person's words only, like
// lettering: phrase-based, so it can miss other wordings, and it does not inspect the geometry.
const THROUGH_HOLE_REQUEST = /\b(?:through|thru)[- ]?holes?\b|\bholes?\s+(?:all\s+the\s+way\s+)?(?:through|thru)\b|\b(?:mounting|screw|bolt|key\s?ring|keychain|hanging|lanyard|drain|string|peg|pin)\s+holes?\b|\b(?:drill|punch|cut|bore)\w*\s+(?:a\s+|an\s+|two\s+|three\s+|four\s+|\d+\s+)?(?:small\s+|large\s+|round\s+)?holes?\b|\bholes?\s+in\s+(?:each|every|the|all|both)\s+(?:corner|side|end|edge)s?\b/i;

// A raised rim, lip or edge, and asking for one to be removed. Read from the person's words only, so it can miss other phrasings; it is checked
// on the generated geometry (rimMissingProblem), never assumed from the words.
const RIM_REQUEST = /\b(?:raised|lipped|rolled|upturned|turned[- ]up)\s+(?:rim|edge|lip|border)s?\b|\b(?:rim|lip)s?\b/i;
const RIM_REMOVAL = /\b(?:remove|without|drop|delete|lose|no)\s+(?:the\s+|a\s+|any\s+|its\s+)?(?:raised\s+)?(?:rim|lip)s?\b|\bget\s+rid\s+of\s+(?:the\s+)?(?:raised\s+)?(?:rim|lip)s?\b/i;

// A hole straight through the centre of a round object: a washer, spacer, bushing, a flat-sided ring, an inner diameter. Supported (a ring), and
// checked on the generated geometry. Phrase-based like the others.
const CENTRE_HOLE_REQUEST = /\b(?:washers?|spacers?|bushings?|grommets?|eyelets?|annulus)\b|\bflat[- ]sided\s+rings?\b|\b(?:inner|inside|internal)\s+diameter\b|\bholes?\s+(?:all\s+the\s+way\s+)?(?:through|in|at)\s+(?:the\s+)?(?:middle|centre|center)\b|\b(?:centre|center|middle)\s+holes?\b/i;

/** What the person explicitly asked to receive, read from their own words: { markdown, model, app, lettering, throughHole, centreHole, rim, rimRemoval }. */
export function requestedBuildDeliverable(text) {
  const value = String(text ?? "");
  return {
    markdown: MARKDOWN_REQUEST.test(value), model: MODEL_REQUEST.test(value), app: APP_REQUEST.test(value),
    lettering: LETTERING_REQUEST.test(value) || LETTERING_NAME.test(value),
    centreHole: CENTRE_HOLE_REQUEST.test(value), throughHole: THROUGH_HOLE_REQUEST.test(value) && !CENTRE_HOLE_REQUEST.test(value),
    rim: RIM_REQUEST.test(value) && !RIM_REMOVAL.test(value), rimRemoval: RIM_REMOVAL.test(value),
  };
}

/** Per-turn lines for Tecton when the deliverable is explicit, or null. */
export function deliverableInstruction(requested, options = {}) {
  const lines = [];
  if (requested?.markdown) {
    if (requested.model) lines.push("This request asks for a 3D model and a Markdown (.md) file: use kind \"model\" with entry \"model.json\", and include the Markdown file it asks for.");
    else if (requested.app) lines.push("This request asks for an app and a Markdown (.md) file: include the Markdown file it asks for in the project.");
    else lines.push("This request asks for a Markdown (.md) file: answer with kind \"document\" and a .md entry. Do not make a 3D model or an app unless asked.");
  }
  // Lettering matters only when a 3D object is being made or changed.
  if (requested?.lettering && (requested.model || !requested.markdown)) {
    lines.push("The request includes lettering, a name or engraving on an object. That cannot be modelled yet: build or keep the shape without it, add no parts for it, and do not describe it as part of the model. VibhavOS tells the person it was not added.");
  }
  if (requested?.throughHole && (requested.model || !requested.markdown)) {
    lines.push("The request includes a hole. Cutting a hole out of a part is not supported. A round hole through the centre of a round object can be made by building that part as a ring (outerRadius and innerRadius); any other hole (off-centre, square, through a box) cannot be made: do not fill it in with a solid part or present the shape as having it, and do not describe it as part of the model. VibhavOS tells the person the hole is not verified.");
  }
  if (requested?.centreHole && (requested.model || !requested.markdown)) {
    lines.push("The request includes a hole through the centre (a washer, spacer or flat-sided ring). Build that part as a ring: outerRadius and innerRadius (the hole's radius), never as a solid cylinder. VibhavOS measures the saved shape and does not save a round one with no hole through its centre.");
  }
  // A raised rim, asked for now or kept from the previous version. VibhavGPT measures it on the saved shape.
  if ((requested?.rim && (requested.model || !requested.markdown)) || options.rimKept) {
    lines.push(`${options.rimKept && !requested?.rim ? "The current model has a raised rim and the person did not ask to remove it: keep it." : "The request includes a raised rim."} Build the rim as a ring part on top of the base at its edge: outerRadius equal to the base's radius, innerRadius smaller by the rim's width, and position z equal to the base's thickness; when the size or the base changes, change the ring with it. VibhavOS measures the saved shape and does not save one whose edge does not rise above its middle.`);
  }
  return lines.length ? lines.join(" ") : null;
}

// ---- Lettering is not supported: say so, and never count a README change as the requested geometry change ---------------------------------

/** The text of the 3D description among a set of files, or null. */
export function modelSpecText(files = []) {
  return files.find((file) => isModelSpecPath(file.path))?.content ?? null;
}

/** Whether two descriptions build the same object (parts and units; the name is a label, not geometry). Unreadable ones are never equal. */
export function specsEquivalent(a, b) {
  try {
    const left = validateModelSpec(parseModelSpec(a));
    const right = validateModelSpec(parseModelSpec(b));
    return JSON.stringify({ units: left.units, parts: left.parts }) === JSON.stringify({ units: right.units, parts: right.parts });
  } catch { return false; }
}

const LETTERING_NOTICE = "Lettering was not added: VibhavOS can't model raised lettering or engraving yet, so the name or words you asked for are not in the 3D object. You can add them in your slicer or CAD app.";

export const THROUGH_HOLE_NOTICE = "Cutting holes out of existing parts is not supported: the only holes the 3D generator makes are the middle of a ring (a washer or flat-sided ring) and of a torus. The requested hole has not been verified in this model: check the preview, and add it in your slicer or CAD app if it is missing.";

/** VibhavGPT's own notices for requested 3D features it cannot model, from the person's words (requestedBuildDeliverable). */
export function unsupportedFeatureNotices(requested) {
  const notices = [];
  if (requested?.lettering) notices.push(LETTERING_NOTICE);
  if (requested?.throughHole) notices.push(THROUGH_HOLE_NOTICE);
  return notices;
}

/** The reply when only unsupported features were asked for and the 3D shape did not otherwise change: nothing is saved. */
export function unsupportedUnchangedReply(notices, previousRevision) {
  return `${notices.join(" ")} Because the shape itself did not change, nothing was saved${previousRevision > 0 ? ` and version ${previousRevision} of your project is unchanged` : ""}.`;
}

/** The reply when lettering was asked for and the 3D shape did not otherwise change: nothing is saved. */
export function letteringUnchangedReply(previousRevision) {
  return unsupportedUnchangedReply([LETTERING_NOTICE], previousRevision);
}

// ---- Files the model was not shown are kept, explicitly -------------------------------------------------------------------------------------

/**
 * Adds back the files the context did not show (derived output such as lockfiles and bundles, and sources too large for the context) that
 * the reply did not write itself, so an edit that touches a few files never drops the rest. Files the server generates are never carried.
 * A merged set over the limits is refused whole.
 */
export function mergeCarriedFiles(artifact, carry = []) {
  if (artifact?.status !== "files" || !carry.length) return artifact;
  const have = new Set(artifact.files.map((file) => file.path.toLowerCase()));
  const kept = carry.filter((file) => !have.has(file.path.toLowerCase()));
  if (!kept.length) return artifact;
  const files = [...artifact.files, ...kept.map((file) => ({ path: file.path, content: file.content, bytes: file.bytes, type: file.type }))].sort((a, b) => a.path.localeCompare(b.path));
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (files.length > ARTIFACT_LIMITS.maxFiles || totalBytes > ARTIFACT_LIMITS.maxTotalBytes) {
    return { status: "invalid", reply: artifact.reply, problem: "The project with its unchanged files is larger than Build can keep.", code: "too_large" };
  }
  return { ...artifact, files, totalBytes };
}

// Failures that a second, corrected reply can fix. A cut-off reply, a project over the limits, or a storage or ownership problem cannot be
// fixed by writing again, so they are reported, never retried.
export const BUILD_REPAIRABLE_CODES = Object.freeze(new Set([
  "model_json_syntax", "model_schema", "model_geometry", "rim_missing", "centre_hole_missing", "missing_markdown", "wrong_deliverable", "bad_entry", "unsupported_kind", "bad_type", "bad_path",
  "duplicate_file", "empty_file", "no_files", "missing_project_line", "unterminated_file", "generated_file_written",
  // Batch 5: a follow-up's edit that does not match the current files, and a web project that does not build or cannot do what was asked.
  "edit_mismatch", "edit_missing_file", "unterminated_edit", "preview_failed", "no_script", "placeholder_content",
]));

const EDIT_CODES = new Set(["edit_mismatch", "edit_missing_file", "unterminated_edit"]);

/** The one repair instruction: the exact problem, and the same request. */
export function buildRepairInstruction(problem, code) {
  const next = EDIT_CODES.has(code)
    ? "Write the change again: copy each FIND text exactly from the current file as shown above (a few whole lines that appear only once), or write the whole changed file with a FILE block. Files you do not mention are kept. Describe only what the files contain."
    : "Write the project again in the file format, fixing exactly that and keeping everything else the person asked for. On a change to an existing project, you may use EDIT blocks; files you do not mention are kept. Describe only what the files contain.";
  return [`Your files could not be saved: ${problem}`, next].join("\n");
}

// What the person reads for each kind of failure (2026-11-23). The raw parser or schema text ("not valid JSON (line 8, column 21)",
// "Part 3 has an unknown type") is for the developer log; it names files and fields the person never asked for.
const PLAIN_PROBLEMS = Object.freeze({
  model_json_syntax: "the 3D design came back in a form VibhavOS couldn't read.",
  model_schema: "the 3D design used a shape or setting VibhavOS can't build yet (raised lettering and engraving are not supported) or a size that doesn't work.",
  model_geometry: "the 3D shape didn't come out as a closed, printable object.",
  rim_missing: "the 3D design didn't have the raised rim: its middle came out as high as its edge.",
  centre_hole_missing: "the 3D design didn't have the hole through its centre: it came out solid there.",
  generated_file_written: "the 3D design included a file that VibhavOS makes itself.",
  empty_file: "one of the files came back empty.",
  no_files: "no files came back.",
  unterminated_file: "the reply ended in the middle of a file.",
  missing_project_line: "the files came back without saying what kind of project they were.",
  edit_mismatch: "the change didn't line up with the current files of your project.",
  edit_missing_file: "the change referred to a file your project doesn't have.",
  unterminated_edit: "the change ended before it was finished.",
  preview_failed: "the updated project didn't build into a working preview.",
  no_script: "the project came back without the code its buttons and controls need to work.",
  placeholder_content: "the project came back with placeholder text instead of real content.",
});

/** The sentence the person sees for a failure: plain words for the kinds a model slip causes, the checked message for the rest. */
export function plainProblem(problem, code) {
  return PLAIN_PROBLEMS[code] ?? String(problem ?? "").replace(/^[\w./-]+\.(?:json|md|html|js|jsx|css|stl|obj|txt):\s*/i, "").replace(/^[A-Z]/, (c) => c.toLowerCase());
}

/** What the person is told when nothing was saved. Never the model's own summary: it described files that were not kept. */
export function buildFailureReply(problem, { previousRevision = 0, repaired = false, code, currentRevision } = {}) {
  if (code === "build_stale") {
    return `I couldn't save this edit: the project changed while it was being written (it is now at version ${currentRevision ?? previousRevision}), so nothing was overwritten. Ask again to apply your change to the latest version.`;
  }
  const kept = previousRevision > 0 ? ` Version ${previousRevision} of your project is unchanged.` : " Nothing was saved, so there is no project yet.";
  const tried = repaired ? " VibhavOS tried once more and the second attempt had a problem too." : "";
  // The way forward depends on the failure: a model slip can be asked again more simply; a full storage or a cut-off reply cannot.
  const next = EDIT_CODES.has(code) || code === "preview_failed"
    ? " You can try the change again, or describe it more specifically."
    : BUILD_REPAIRABLE_CODES.has(code) ? " You can ask for a simpler version, or for a written description (a Markdown file) instead." : "";
  return `I couldn't save this build: ${plainProblem(problem, code)}${tried}${kept}${next}`;
}

// ---- A saved 3D model is described by VibhavGPT, from the saved files, never by the model (2026-11-23) --------------------------------------
// A live test showed the model describing a "4 mm thick" coaster "with a raised rim" whose description was in fact a solid raised disc 8 mm
// tall. Build cannot verify features (a rim, a recess, a fit) from a description, so for a 3D save the reply is VibhavGPT's own: what was
// saved, and the overall bounds measured from the generated STL. The model's prose is not shown at all, live or stored.

const MM_PER_UNIT = Object.freeze({ mm: 1, cm: 10, m: 1000, in: 25.4 });

/** Overall X, Y and Z extents of an ASCII STL, in millimetres: the file's coordinates are in the description's units (default mm). */
export function stlBoundsMm(stl, units = "mm") {
  const factor = MM_PER_UNIT[units] ?? 1;
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (const m of String(stl).matchAll(/^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)/gm)) {
    for (let i = 0; i < 3; i += 1) { const v = Number(m[i + 1]); if (!Number.isFinite(v)) return null; min[i] = Math.min(min[i], v); max[i] = Math.max(max[i], v); }
  }
  if (!Number.isFinite(min[0])) return null;
  return max.map((v, i) => (v - min[i]) * factor);
}

const formatMm = (value) => { const rounded = Math.round(value * 10) / 10; return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1); };

/** Each generated STL in a saved set, with its overall bounds in mm and the units its description was drawn in. */
export function savedModelBounds(files) {
  const out = [];
  for (const spec of files.filter((file) => /(?:^|\/)(?:[^/]+\.)?model\.json$/i.test(file.path))) {
    const stlPath = spec.path.replace(/(?:\.model)?\.json$/i, ".stl");
    const stl = files.find((file) => file.path.toLowerCase() === stlPath.toLowerCase());
    if (!stl) continue;
    let units = "mm";
    try { units = validateModelSpec(parseModelSpec(spec.content)).units; } catch { /* the saved set was validated; keep the default */ }
    const bounds = stlBoundsMm(stl.content, units);
    if (bounds) out.push({ path: stl.path, units, bounds });
  }
  return out;
}

/** The STL a model description generates: model.json → model.stl, lid.model.json → lid.stl. */
export function generatedStlPath(specPath) { return String(specPath).replace(/(?:\.model)?\.json$/i, ".stl"); }

/** The repair-facing problem when a round model has no raised rim: what was measured, why, and the supported way to build one. */
function rimMissingProblem(path, reason, rim) {
  const why = reason === "kept" ? "the previous version has a raised rim and the request did not ask to remove it" : "a raised rim was asked for";
  return `${path}: ${why}, but the generated shape has none: its middle is ${formatMm(rim.middleTop)} mm high and its edge ${formatMm(rim.edgeTop)} mm, so the edge does not rise above the middle. Parts are only added, so a part covering the middle (a second cylinder, or a revolve profile that closes through the axis) fills it. Build the rim as a ring part on top of the base at its edge: {"type": "ring", "outerRadius": <the base's radius>, "innerRadius": <that radius minus the rim's width>, "height": <the rim's height>, "position": [0, 0, <the base's thickness>]}. The model was not saved.`;
}

/** Whether a saved model description (an edit's current model.json) has a raised rim, measured on what it generates. */
export function specRaisedRim(specText) {
  try {
    const generated = generateStl(parseModelSpec(specText));
    return raisedRim(generated.stl, MM_PER_UNIT[generated.units] ?? 1);
  } catch { return { checked: false }; }
}

export const MODEL_SAVED_CAVEAT = "These are the overall bounds of the saved file, not its thickness, rim height or any other feature, and not a check that it prints. VibhavOS does not verify that every feature you asked for is in the model: check the preview, and your slicer or CAD app, before printing.";

/** The whole reply for a saved 3D model: the save, the measured bounds, what they do not mean, and VibhavGPT's own limitation notices. */
export function modelSavedReply({ revision, entry, files, notices = [], rim = null, hole = null }) {
  const names = files.map((file) => file.path).join(", ");
  const lines = [`3D model saved as version ${revision} (${names}).`];
  const measured = savedModelBounds(files);
  for (const { path, units, bounds } of measured) {
    const label = measured.length > 1 ? `Saved model bounds (${path})` : "Saved model bounds";
    lines.push(`${label}: ${bounds.map(formatMm).join(" × ")} mm${units === "mm" ? "" : ` (the file is drawn in ${units}; STL files do not record units)`}.`);
  }
  if (rim?.checked && rim.present) lines.push(`Raised rim, measured on the saved file: its edge rises ${formatMm(rim.rise)} mm above its middle.`);
  if (hole?.checked && hole.present) lines.push("Hole through the centre, measured on the saved file: present.");
  lines.push(MODEL_SAVED_CAVEAT);
  lines.push(...notices);
  lines.push(`Open ${entry} in the project panel to preview or download it.`);
  return lines.join("\n\n");
}

// ---- While the files are saved, and if saving never finished -------------------------------------------------------------------------------
// The final reply is written in the same transaction as the version (projects.js saveRevision), so a saved version always has its final reply,
// and a failed save stores its failure reply (a persisted, definite outcome). Until one of those is written the stored reply is one of these
// placeholders, never the model's words. A placeholder's age proves nothing: a slow save can still commit after any grace period. So once the
// save would normally have finished, the placeholder is shown as an unknown status (presentMessages), never as a failure or as "no version".
export const BUILD_SAVING_REPLIES = Object.freeze({ model: "Saving the 3D model…", document: "Saving the document…", project: "Saving the project…" });
export const buildSavingReply = (kind) => BUILD_SAVING_REPLIES[kind === "model" || kind === "document" ? kind : "project"];
const SAVING_SET = new Set(Object.values(BUILD_SAVING_REPLIES));
export const BUILD_SAVE_GRACE_MS = 2 * 60 * 1000;
export const BUILD_SAVE_STATUS_UNKNOWN_REPLY = "The final status of this build is unavailable. Check the project's saved versions before trying again.";

/** The text to show for a stored Build reply: a long-standing saving placeholder becomes a neutral unknown status, never a claimed outcome. */
export function reconcileBuildReply(content, createdAt, now = Date.now()) {
  if (!SAVING_SET.has(content)) return content;
  const at = createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  return Number.isFinite(at) && now - at < BUILD_SAVE_GRACE_MS ? content : BUILD_SAVE_STATUS_UNKNOWN_REPLY;
}

/** One checked line about what was saved, added after the summary. */
export function buildSavedNote({ revision, kind, entry, files }) {
  const names = files.map((file) => file.path).join(", ");
  const what = kind === "document" ? "Document" : kind === "model" ? "3D model" : "Project";
  return `${what} saved as version ${revision} (${names}). Open ${entry} in the project panel to preview or download it.`;
}
