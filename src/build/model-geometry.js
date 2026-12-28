// Measurements of a generated ASCII STL (2026-11-23). Pure functions: no network, no app state, nothing evaluated.
//
// Two real-model runs saved coasters "with a raised rim" that had none: a second solid cylinder stacked on the plate, and a revolve profile
// that closed through the axis into a solid layer. Neither can be caught from the model's words or from overall bounds. These measure the
// generated geometry itself: heights are found by casting a vertical line through the triangles at each sample point (the highest surface
// hit is the top there), so overlapping parts are measured as their union, as a slicer joins them.

const TRIANGLE = /facet normal\s+\S+\s+\S+\s+\S+\s+outer loop\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;

export function readTriangles(stl) {
  return [...String(stl).matchAll(TRIANGLE)].map((m) => [[+m[1], +m[2], +m[3]], [+m[4], +m[5], +m[6]], [+m[7], +m[8], +m[9]]]);
}

export function bounds(triangles) {
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (const t of triangles) for (const p of t) for (let i = 0; i < 3; i += 1) { min[i] = Math.min(min[i], p[i]); max[i] = Math.max(max[i], p[i]); }
  return { min, max, size: max.map((v, i) => v - min[i]) };
}

/** The highest surface directly above (x, y), or null when the vertical line there misses the object. */
export function topAt(triangles, x, y) {
  let top = null;
  for (const [a, b, c] of triangles) {
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(d) < 1e-12) continue; // a vertical face: it has no top
    const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
    const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
    const w = 1 - u - v;
    if (u < -1e-9 || v < -1e-9 || w < -1e-9) continue;
    const z = u * a[2] + v * b[2] + w * c[2];
    if (top === null || z > top) top = z;
  }
  return top;
}

const round = (v, places = 2) => (v == null ? null : Math.round(v * 10 ** places) / 10 ** places);

/**
 * Measures a round object centred on its bounds, in the file's units: { bounds, diameter, overallHeight, centreThickness, rimTop, rimRise,
 * centreFlat, middleTop, round, profile }. Samples run along a ray slightly off the X axis, away from the seams of the triangle fans.
 */
export function measureRound(stl, { samples = 60 } = {}) {
  const triangles = readTriangles(stl);
  if (!triangles.length) return null;
  const box = bounds(triangles);
  const cx = (box.min[0] + box.max[0]) / 2; const cy = (box.min[1] + box.max[1]) / 2;
  const radius = Math.min(box.size[0], box.size[1]) / 2;
  const angle = 0.123;
  const at = (r) => topAt(triangles, cx + r * Math.cos(angle), cy + r * Math.sin(angle));
  const profile = [];
  for (let i = 0; i <= samples; i += 1) { const r = (radius * 0.985 * i) / samples; profile.push({ r, top: at(r) }); }
  // A narrow rim can be a small fraction of the radius (2 mm on a 150 mm coaster is the outer 1.3%): the outer band is sampled densely, to
  // 99.7% of the radius (inside the faceted outline of a 64-segment part).
  for (let i = 1; i <= 48; i += 1) { const r = radius * (0.9 + (0.097 * i) / 48); profile.push({ r, top: at(r) }); }
  profile.sort((a, b) => a.r - b.r);
  const centreTop = at(radius * 0.01);
  const outer = profile.filter((p) => p.r >= radius * 0.75 && p.top != null);
  const middle = profile.filter((p) => p.r <= radius * 0.5 && p.top != null);
  const inner = profile.filter((p) => p.r <= radius * 0.6 && p.top != null);
  const rimTop = outer.length ? Math.max(...outer.map((p) => p.top)) : null;
  const middleTop = middle.length ? Math.max(...middle.map((p) => p.top)) : null;
  const larger = Math.max(box.size[0], box.size[1]);
  return {
    bounds: box.size.map((v) => round(v)),
    diameter: [round(box.size[0]), round(box.size[1])],
    overallHeight: round(box.size[2]),
    centreThickness: centreTop == null ? null : round(centreTop - box.min[2]),
    rimTop: rimTop == null ? null : round(rimTop - box.min[2]),
    rimRise: rimTop == null || centreTop == null ? null : round(rimTop - centreTop),
    middleTop: middleTop == null ? null : round(middleTop - box.min[2]),
    centreFlat: centreTop != null && inner.length > 0 && inner.every((p) => p.top <= centreTop + 0.05),
    round: larger > 0 && Math.abs(box.size[0] - box.size[1]) / larger <= 0.02,
    profile: profile.map((p) => ({ r: round(p.r), top: p.top == null ? null : round(p.top - box.min[2]) })),
  };
}

/**
 * Whether a round object has a hole straight through its centre (a washer, a ring): the vertical line through the middle meets no surface.
 * { checked: false } when the object is not round.
 */
export function centreHole(stl) {
  const m = measureRound(stl);
  if (!m || !m.round) return { checked: false };
  return { checked: true, present: m.centreThickness === null };
}

/** Rims are checked at this rise, in millimetres: a lip lower than this is not a raised rim anyone asked for. */
export const MIN_RIM_RISE_MM = 0.5;

/**
 * Whether a round object has a raised rim: its edge (the outer quarter of the radius) rises at least MIN_RIM_RISE_MM above everything in the
 * middle half. { checked: false } when the object is not round, so nothing is claimed either way; otherwise { checked: true, present, rise,
 * middleTop, edgeTop } in millimetres.
 */
export function raisedRim(stl, mmPerUnit = 1) {
  const m = measureRound(stl);
  if (!m || !m.round || m.rimTop == null || m.middleTop == null) return { checked: false };
  const rise = round((m.rimTop - m.middleTop) * mmPerUnit);
  return { checked: true, present: rise >= MIN_RIM_RISE_MM, rise, middleTop: round(m.middleTop * mmPerUnit), edgeTop: round(m.rimTop * mmPerUnit) };
}
