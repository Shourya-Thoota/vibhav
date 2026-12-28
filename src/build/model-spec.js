// Build's 3D helper (owner decision, 2026-11-16). Tecton does not write triangle coordinates (a live test showed it cannot do so reliably);
// it writes a small JSON description of the object, and this module turns it into a valid ASCII STL on the server. The JSON is checked
// against a fixed schema and fixed limits first; nothing in it is run. The STL is generated deterministically (the same JSON always gives
// the same bytes), with outward normals, and it is what the preview draws and what the person downloads.
//
// Schema "vibhavgpt-model/1":
//   { "format": "vibhavgpt-model/1", "name": "Plate", "units": "mm", "parts": [ <part>, ... ] }
// Parts (every one may also have "position": [x, y, z] and "rotation": [rx, ry, rz] in degrees, applied X then Y then Z):
//   { "type": "box", "size": [x, y, z] }                                   centred on its position
//   { "type": "cylinder", "radius": r, "height": h, "segments": n }        base on z = 0, around the Z axis
//   { "type": "cone", "radiusBottom": r1, "radiusTop": r2, "height": h, "segments": n }
//   { "type": "sphere", "radius": r, "segments": n, "rings": m }           centred on its position
//   { "type": "torus", "majorRadius": R, "minorRadius": r, "segments": n, "tubeSegments": m }
//   { "type": "ring", "outerRadius": R, "innerRadius": r, "height": h, "segments": n }   a flat-sided ring (washer, rim) around the Z axis,
//                                                                          base on z = 0, with a round hole of radius r through it
//   { "type": "revolve", "profile": [[r, z], ...], "segments": n }         a side profile turned around the Z axis (plates, cups, vases)
// A revolve profile is always closed through the axis: from its last point straight to the axis, down (or up) the axis, and out to its first
// point. So a profile that only climbs the outside, such as [[0, 4], [50, 4], [50, 6], [47, 6]], is a solid layer from z 4 to 6 across the
// whole radius, not a rim; and a profile that encloses no area (a single line) is refused, because it adds no solid (2026-11-23).
// Parts are placed together in one file; overlapping parts are joined by the slicer, as slicers do with multi-body STL files. Parts are only
// ever added: nothing is cut away, so a hole can only exist where no part fills it (a ring's middle, a torus's middle).

export const MODEL_SPEC_FORMAT = "vibhavgpt-model/1";
export const MODEL_SPEC_LIMITS = Object.freeze({ maxParts: 64, maxDimension: 10_000, minSegments: 3, maxSegments: 256, maxProfilePoints: 200, maxTriangles: 16_000, maxBytes: 64 * 1024, maxStlBytes: 4 * 1024 * 1024 });
const UNITS = new Set(["mm", "cm", "m", "in"]);
const TYPES = new Set(["box", "cylinder", "cone", "sphere", "torus", "ring", "revolve"]);

export class ModelSpecError extends Error {}

const fail = (message) => { throw new ModelSpecError(message); };
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
function size(value, where) {
  if (!isNumber(value) || value <= 0 || value > MODEL_SPEC_LIMITS.maxDimension) fail(`${where} must be a number above 0 and at most ${MODEL_SPEC_LIMITS.maxDimension}.`);
  return value;
}
function coordinate(value, where) {
  if (!isNumber(value) || Math.abs(value) > MODEL_SPEC_LIMITS.maxDimension) fail(`${where} must be a number between -${MODEL_SPEC_LIMITS.maxDimension} and ${MODEL_SPEC_LIMITS.maxDimension}.`);
  return value;
}
function segments(value, where, fallback) {
  const n = value === undefined ? fallback : value;
  if (!Number.isInteger(n) || n < MODEL_SPEC_LIMITS.minSegments || n > MODEL_SPEC_LIMITS.maxSegments) fail(`${where} must be a whole number from ${MODEL_SPEC_LIMITS.minSegments} to ${MODEL_SPEC_LIMITS.maxSegments}.`);
  return n;
}
function triple(value, where, check) {
  if (!Array.isArray(value) || value.length !== 3) fail(`${where} must be a list of three numbers.`);
  return value.map((v, i) => check(v, `${where}[${i}]`));
}
const allowed = (object, keys, where) => {
  for (const key of Object.keys(object)) if (!keys.includes(key)) fail(`${where} has an unknown field "${String(key).slice(0, 30)}".`);
};

/** Checks a spec and returns it normalised, or throws ModelSpecError with a plain reason. */
export function validateModelSpec(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("The model must be a JSON object.");
  allowed(input, ["format", "name", "units", "parts", "notes"], "The model");
  if (input.format !== MODEL_SPEC_FORMAT) fail(`The model's "format" must be "${MODEL_SPEC_FORMAT}".`);
  const units = input.units ?? "mm";
  if (!UNITS.has(units)) fail(`"units" must be one of ${[...UNITS].join(", ")}.`);
  const name = String(input.name ?? "Model").replace(/[^\w .-]/g, "").slice(0, 60).trim() || "Model";
  if (!Array.isArray(input.parts) || !input.parts.length) fail("The model needs at least one part.");
  if (input.parts.length > MODEL_SPEC_LIMITS.maxParts) fail(`The model has more than ${MODEL_SPEC_LIMITS.maxParts} parts.`);
  const parts = input.parts.map((part, index) => {
    const where = `Part ${index + 1}`;
    if (!part || typeof part !== "object" || Array.isArray(part)) fail(`${where} must be an object.`);
    if (!TYPES.has(part.type)) fail(`${where} has an unknown type; use one of ${[...TYPES].join(", ")}.`);
    const common = ["type", "position", "rotation", "name"];
    const placed = {
      type: part.type,
      position: part.position === undefined ? [0, 0, 0] : triple(part.position, `${where} position`, coordinate),
      rotation: part.rotation === undefined ? [0, 0, 0] : triple(part.rotation, `${where} rotation`, (v, w) => { if (!isNumber(v) || Math.abs(v) > 360) fail(`${w} must be degrees between -360 and 360.`); return v; }),
    };
    switch (part.type) {
      case "box": allowed(part, [...common, "size"], where); return { ...placed, size: triple(part.size, `${where} size`, size) };
      case "cylinder": allowed(part, [...common, "radius", "height", "segments"], where);
        return { ...placed, radiusBottom: size(part.radius, `${where} radius`), radiusTop: part.radius, height: size(part.height, `${where} height`), segments: segments(part.segments, `${where} segments`, 48) };
      case "cone": allowed(part, [...common, "radiusBottom", "radiusTop", "height", "segments"], where);
        if (!isNumber(part.radiusTop) || part.radiusTop < 0 || part.radiusTop > MODEL_SPEC_LIMITS.maxDimension) fail(`${where} radiusTop must be 0 or more.`);
        return { ...placed, radiusBottom: size(part.radiusBottom, `${where} radiusBottom`), radiusTop: part.radiusTop, height: size(part.height, `${where} height`), segments: segments(part.segments, `${where} segments`, 48) };
      case "sphere": allowed(part, [...common, "radius", "segments", "rings"], where);
        return { ...placed, radius: size(part.radius, `${where} radius`), segments: segments(part.segments, `${where} segments`, 32), rings: segments(part.rings, `${where} rings`, 16) };
      case "torus": allowed(part, [...common, "majorRadius", "minorRadius", "segments", "tubeSegments"], where); {
        const R = size(part.majorRadius, `${where} majorRadius`); const r = size(part.minorRadius, `${where} minorRadius`);
        if (r >= R) fail(`${where} minorRadius must be smaller than majorRadius.`);
        return { ...placed, majorRadius: R, minorRadius: r, segments: segments(part.segments, `${where} segments`, 48), tubeSegments: segments(part.tubeSegments, `${where} tubeSegments`, 16) };
      }
      case "ring": allowed(part, [...common, "outerRadius", "innerRadius", "height", "segments"], where); {
        const R = size(part.outerRadius, `${where} outerRadius`);
        const r = size(part.innerRadius, `${where} innerRadius`);
        if (r >= R) fail(`${where} innerRadius (the hole) must be smaller than outerRadius. For a solid disc with no hole, use a cylinder.`);
        return { ...placed, outerRadius: R, innerRadius: r, height: size(part.height, `${where} height`), segments: segments(part.segments, `${where} segments`, 64) };
      }
      case "revolve": allowed(part, [...common, "profile", "segments"], where); {
        if (!Array.isArray(part.profile) || part.profile.length < 2 || part.profile.length > MODEL_SPEC_LIMITS.maxProfilePoints) fail(`${where} profile must have 2 to ${MODEL_SPEC_LIMITS.maxProfilePoints} [radius, z] points.`);
        const profile = part.profile.map((point, i) => {
          if (!Array.isArray(point) || point.length !== 2) fail(`${where} profile point ${i + 1} must be [radius, z].`);
          const [r, z] = point;
          if (!isNumber(r) || r < 0 || r > MODEL_SPEC_LIMITS.maxDimension) fail(`${where} profile point ${i + 1}: the radius must be 0 or more.`);
          return [r, coordinate(z, `${where} profile point ${i + 1} z`)];
        });
        if (!profile.some(([r]) => r > 0)) fail(`${where} profile must reach out from the axis.`);
        // Closed through the axis exactly as it is built (revolveTriangles), a profile must enclose some area: a line adds no solid.
        if (Math.abs(closedProfileArea(profile)) < 1e-9 * Math.max(1, ...profile.map(([pr, pz]) => Math.max(Math.abs(pr), Math.abs(pz)))) ** 2) {
          fail(`${where} profile encloses no area, so it adds no solid. A revolve profile is the outline of the cross-section, closed through the axis: go out along the bottom, up the outer side, and back in along the top (for a raised rim on a base, use a ring part instead).`);
        }
        return { ...placed, profile, segments: segments(part.segments, `${where} segments`, 64) };
      }
      default: return fail(`${where} has an unknown type.`);
    }
  });
  return { format: MODEL_SPEC_FORMAT, name, units, parts };
}

// ---- Geometry ------------------------------------------------------------------------------------------------------------------------

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const TAU = Math.PI * 2;

/** A revolve profile closed through the axis the way revolveTriangles builds it, and its signed area in the (r, z) plane. */
function closeThroughAxis(profileIn) {
  const profile = profileIn.slice();
  if (profile[0][0] !== 0) profile.unshift([0, profile[0][1]]);
  if (profile.at(-1)[0] !== 0) profile.push([0, profile.at(-1)[1]]);
  return profile;
}
function closedProfileArea(profileIn) {
  const profile = closeThroughAxis(profileIn);
  let area = 0;
  for (let i = 0; i < profile.length; i += 1) { const [r1, z1] = profile[i]; const [r2, z2] = profile[(i + 1) % profile.length]; area += r1 * z2 - r2 * z1; }
  return area / 2;
}

/** A closed loop of [r, z] points that never touches the axis, turned around Z without closing through the axis: a torus or a ring. */
function tubeTriangles(loopIn, n) {
  const loop = loopIn.slice();
  if (loop[0][0] !== loop.at(-1)[0] || loop[0][1] !== loop.at(-1)[1]) loop.push(loop[0]);
  let area = 0;
  for (let i = 0; i < loop.length - 1; i += 1) area += loop[i][0] * loop[i + 1][1] - loop[i + 1][0] * loop[i][1];
  const pts = area < 0 ? loop.slice().reverse() : loop;
  const out = [];
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [r1, z1] = pts[i]; const [r2, z2] = pts[i + 1];
    for (let k = 0; k < n; k += 1) {
      const a1 = (k * TAU) / n; const a2 = ((k + 1) % n) * TAU / n;
      const a = [r1 * Math.cos(a1), r1 * Math.sin(a1), z1]; const b = [r1 * Math.cos(a2), r1 * Math.sin(a2), z1];
      const c = [r2 * Math.cos(a2), r2 * Math.sin(a2), z2]; const d = [r2 * Math.cos(a1), r2 * Math.sin(a1), z2];
      out.push([a, b, c], [a, c, d]);
    }
  }
  return out;
}

// A closed profile [r, z] turned around the Z axis. The profile is closed through the axis at both ends, and its direction is set so the
// surface faces outward. Triangles that collapse on the axis are skipped.
function revolveTriangles(profileIn, n) {
  const profile = closeThroughAxis(profileIn);
  // Signed area in the (r, z) plane, closing along the axis: positive is counter-clockwise.
  let area = 0;
  for (let i = 0; i < profile.length; i += 1) { const [r1, z1] = profile[i]; const [r2, z2] = profile[(i + 1) % profile.length]; area += r1 * z2 - r2 * z1; }
  const pts = area < 0 ? profile.slice().reverse() : profile;
  const ring = (k) => { const a = (k % n) * TAU / n; return [Math.cos(a), Math.sin(a)]; };
  const out = [];
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [r1, z1] = pts[i]; const [r2, z2] = pts[i + 1];
    for (let k = 0; k < n; k += 1) {
      const [c1, s1] = ring(k); const [c2, s2] = ring(k + 1);
      const a = [r1 * c1, r1 * s1, z1]; const b = [r1 * c2, r1 * s2, z1]; const c = [r2 * c2, r2 * s2, z2]; const d = [r2 * c1, r2 * s1, z2];
      out.push([a, b, c], [a, c, d]);
    }
  }
  return out;
}

function partTriangles(part) {
  switch (part.type) {
    case "box": {
      const [x, y, z] = part.size.map((v) => v / 2);
      const v = [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]];
      const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
      return faces.flatMap(([a, b, c, d]) => [[v[a], v[b], v[c]], [v[a], v[c], v[d]]]);
    }
    case "cylinder": case "cone":
      return revolveTriangles([[0, 0], [part.radiusBottom, 0], [part.radiusTop, part.height], [0, part.height]], part.segments);
    case "sphere": {
      const profile = [];
      for (let i = 0; i <= part.rings; i += 1) { const a = -Math.PI / 2 + (Math.PI * i) / part.rings; profile.push([Math.max(0, part.radius * Math.cos(a)), part.radius * Math.sin(a)]); }
      profile[0][0] = 0; profile.at(-1)[0] = 0;
      return revolveTriangles(profile, part.segments);
    }
    case "torus": {
      const profile = [];
      for (let i = 0; i < part.tubeSegments; i += 1) { const a = (TAU * i) / part.tubeSegments; profile.push([part.majorRadius + part.minorRadius * Math.cos(a), part.minorRadius * Math.sin(a)]); }
      return tubeTriangles(profile, part.segments);
    }
    case "ring":
      return tubeTriangles([[part.innerRadius, 0], [part.outerRadius, 0], [part.outerRadius, part.height], [part.innerRadius, part.height]], part.segments);
    case "revolve": return revolveTriangles(part.profile, part.segments);
    default: return [];
  }
}

function transform(triangles, { position, rotation }) {
  const [rx, ry, rz] = rotation.map((deg) => (deg * Math.PI) / 180);
  const rot = (p) => {
    let [x, y, z] = p;
    [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
    [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
    [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
    return [x + position[0], y + position[1], z + position[2]];
  };
  return triangles.map((t) => t.map(rot));
}

const num = (v) => { const s = (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6).replace(/\.?0+$/, ""); return s === "-0" ? "0" : s; };

/** The STL for a spec: { stl, triangles, size: [x, y, z], units }. Throws ModelSpecError if the spec is not valid or too detailed. */
export function generateStl(input) {
  const spec = validateModelSpec(input);
  const triangles = [];
  for (const part of spec.parts) {
    for (const t of transform(partTriangles(part), part)) {
      const n = cross(sub(t[1], t[0]), sub(t[2], t[0]));
      const length = Math.hypot(...n);
      if (length < 1e-12) continue; // collapsed on the axis
      triangles.push({ n: n.map((v) => v / length), t });
      if (triangles.length > MODEL_SPEC_LIMITS.maxTriangles) fail(`The model would have more than ${MODEL_SPEC_LIMITS.maxTriangles} triangles; use fewer segments.`);
    }
  }
  if (!triangles.length) fail("The model has no surface.");
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (const { t } of triangles) for (const p of t) for (let i = 0; i < 3; i += 1) { min[i] = Math.min(min[i], p[i]); max[i] = Math.max(max[i], p[i]); }
  const solid = spec.name.replace(/\s+/g, "_");
  const lines = [`solid ${solid}`];
  for (const { n, t } of triangles) {
    lines.push(`  facet normal ${n.map(num).join(" ")}`, "    outer loop", ...t.map((p) => `      vertex ${p.map(num).join(" ")}`), "    endloop", "  endfacet");
  }
  lines.push(`endsolid ${solid}`, "");
  const stl = lines.join("\n");
  if (Buffer.byteLength(stl, "utf8") > MODEL_SPEC_LIMITS.maxStlBytes) fail(`The model's STL would be larger than ${MODEL_SPEC_LIMITS.maxStlBytes / 1024 / 1024} MB; use fewer segments.`);
  return { stl, triangles: triangles.length, size: max.map((v, i) => Number((v - min[i]).toFixed(6))), units: spec.units, name: spec.name };
}

// The three slips models make most often in an otherwise well-formed description (2026-11-23: each one failed a whole build with "not
// valid JSON"): the file wrapped in one Markdown code fence, // or /* */ comments, and a comma before a closing bracket. They are removed
// by a scanner that knows where strings are, so nothing inside a string is ever touched; nothing is evaluated. Anything else (arithmetic
// such as 100 / 2, single quotes, unquoted names) stays an error, with where it is.
const FENCE = /^\s*```[A-Za-z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```\s*$/;
export function tolerantJsonText(text) {
  const source = String(text);
  const fenced = source.match(FENCE);
  const body = fenced ? fenced[1] : source;
  const fixes = fenced ? ["fence"] : [];
  let out = "";
  let inString = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      out += ch;
      if (ch === "\\") { out += body[i + 1] ?? ""; i += 1; } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === "/" && body[i + 1] === "/") { while (i < body.length && body[i] !== "\n") i += 1; out += "\n"; if (!fixes.includes("comment")) fixes.push("comment"); continue; }
    if (ch === "/" && body[i + 1] === "*") { const end = body.indexOf("*/", i + 2); i = end === -1 ? body.length : end + 1; out += " "; if (!fixes.includes("comment")) fixes.push("comment"); continue; }
    if (ch === ",") {
      let j = i + 1;
      while (j < body.length && /\s/.test(body[j])) j += 1;
      if (body[j] === "}" || body[j] === "]") { if (!fixes.includes("trailing-comma")) fixes.push("trailing-comma"); continue; }
    }
    out += ch;
  }
  return { text: out, fixes };
}

/** Where a JSON.parse error is, as "line L, column C", from the engine's message or offset; null if it does not say. */
function errorLocation(message, text) {
  const lc = /line (\d+) column (\d+)/i.exec(message);
  if (lc) return `line ${lc[1]}, column ${lc[2]}`;
  const at = /position (\d+)/i.exec(message);
  if (!at) return null;
  const before = text.slice(0, Number(at[1]));
  const line = before.split("\n").length;
  return `line ${line}, column ${before.length - before.lastIndexOf("\n")}`;
}

/** The character offset a JSON.parse error points at, from its message (position, or line and column); null if it does not say. */
function errorOffset(message, text) {
  const at = /position (\d+)/i.exec(message);
  if (at) return Number(at[1]);
  const lc = /line (\d+) column (\d+)/i.exec(message);
  if (!lc) return null;
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < Number(lc[1]) - 1 && i < lines.length; i += 1) offset += lines[i].length + 1;
  return offset + Number(lc[2]) - 1;
}

const lineColumn = (text, offset) => { const before = text.slice(0, offset); return `line ${before.split("\n").length}, column ${offset - before.lastIndexOf("\n")}`; };
const OPENERS = { "{": "}", "[": "]" };
const NAMES = { "{": "object", "[": "array" };

/**
 * A structural reading of JSON that failed to parse (2026-11-23: a real model twice returned a description missing only its final "}", and a
 * bare "line 1, column 219" did not help it). A string-aware scan of { } [ ] only: nothing is evaluated, and the text is never changed or
 * saved. A specific cause is named only when the evidence is unambiguous; otherwise { kind: "other" }:
 *   unclosed         input ended with delimiters still open, and closing exactly those would make it valid (a confidence test only);
 *   unterminated     input ended inside a string, and the parser's error is at or after that string's opening quote;
 *   mismatched       a closer that does not match what is open (or one with nothing open), and the parser's first error is right there.
 */
export function diagnoseJsonStructure(text, parseError = null) {
  const source = String(text);
  const stack = [];
  let stringStart = -1;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (stringStart >= 0) {
      if (ch === "\\") i += 1;
      else if (ch === '"') stringStart = -1;
      continue;
    }
    if (ch === '"') { stringStart = i; continue; }
    if (ch === "{" || ch === "[") { stack.push({ ch, at: i }); continue; }
    if (ch === "}" || ch === "]") {
      const open = stack.at(-1);
      if (!open || OPENERS[open.ch] !== ch) {
        const offset = parseError ? errorOffset(String(parseError.message ?? ""), source) : null;
        if (offset !== i) return { kind: "other" };
        return open
          ? { kind: "mismatched", found: ch, at: lineColumn(source, i), expected: OPENERS[open.ch], openedAt: lineColumn(source, open.at) }
          : { kind: "mismatched", found: ch, at: lineColumn(source, i), expected: null };
      }
      stack.pop();
    }
  }
  if (stringStart >= 0) {
    const offset = parseError ? errorOffset(String(parseError.message ?? ""), source) : null;
    if (offset === null || offset < stringStart) return { kind: "other" };
    return { kind: "unterminated", openedAt: lineColumn(source, stringStart) };
  }
  if (stack.length) {
    const closers = stack.slice().reverse().map((open) => OPENERS[open.ch]).join("");
    try { JSON.parse(source.trimEnd() + closers); } catch { return { kind: "other" }; }
    return { kind: "unclosed", open: stack.map((open) => ({ type: NAMES[open.ch], at: lineColumn(source, open.at) })), closers };
  }
  return { kind: "other" };
}

/** The repair-facing sentence for a structural diagnosis, or null for "other" (the caller keeps its own message). Never shown to the person. */
export function structuralJsonProblem(diagnosis) {
  switch (diagnosis?.kind) {
    case "unclosed": {
      if (diagnosis.open.length === 1) {
        const [open] = diagnosis.open;
        return `it ended with an unclosed ${open.type} (opened at ${open.at}). Return the complete corrected file, including its closing ${open.type === "object" ? "brace" : "bracket"}`;
      }
      const inner = diagnosis.open.at(-1);
      return `it ended with ${diagnosis.open.length} unclosed objects or arrays (the innermost, an ${inner.type}, opened at ${inner.at}). Return the complete corrected file, closing every one of them`;
    }
    case "unterminated":
      return `it ended inside a string that was never closed (its opening quote is at ${diagnosis.openedAt}). Return the complete corrected file, with that string closed`;
    case "mismatched":
      return diagnosis.expected
        ? `it has a closing "${diagnosis.found}" at ${diagnosis.at} where "${diagnosis.expected}" was expected (to close what opened at ${diagnosis.openedAt}). Return the complete corrected file, with its brackets and braces matched`
        : `it has an extra closing "${diagnosis.found}" at ${diagnosis.at}, after the description was already complete. Return the complete corrected file, with its brackets and braces matched`;
    default:
      return null;
  }
}

/** Reads a spec file's text: the parsed spec, or ModelSpecError (bad JSON, too large). `fixes` lists any of the slips above that were removed. */
export function parseModelSpec(text, { report } = {}) {
  if (Buffer.byteLength(String(text), "utf8") > MODEL_SPEC_LIMITS.maxBytes) fail(`The model description is larger than ${MODEL_SPEC_LIMITS.maxBytes / 1024} KB.`);
  const { text: cleaned, fixes } = tolerantJsonText(text);
  try {
    const parsed = JSON.parse(cleaned);
    if (typeof report === "function" && fixes.length) report(fixes);
    return parsed;
  } catch (error) {
    // A confident structural cause gets an actionable sentence for the repair; anything else keeps where the parser stopped. Either way the
    // message keeps "is not valid JSON" (artifacts.js classifies it as model_json_syntax, and the person sees only that code's plain sentence).
    const structural = structuralJsonProblem(diagnoseJsonStructure(cleaned, error));
    if (structural) return fail(`The model description is not valid JSON: ${structural}.`);
    const where = errorLocation(String(error?.message ?? ""), cleaned) ?? (/end of JSON input/i.test(String(error?.message ?? "")) ? "it ended before it was complete" : null);
    const arithmetic = /"[^"]+"\s*:\s*\[?[^"\]\n]*\d\s*[-+*/]\s*\d/.test(cleaned);
    return fail(`The model description is not valid JSON${where ? ` (${where})` : ""}${arithmetic ? ": write plain numbers, not sums such as 100 / 2" : ""}.`);
  }
}
