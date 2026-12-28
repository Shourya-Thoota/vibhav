// Geometry checks for the Build real-model smoke (2026-11-23), specific to the coaster fixture. The measuring itself is the product's own
// (src/build/model-geometry.js), so the harness and Build measure a rim the same way; these add the coaster's requested numbers.
//
// The first smoke's checks were too weak: "thickness" was the lowest upward-facing level (a 2 mm ledge at the edge passed as a "4 mm" coaster)
// and "rim" only asked that something rose above it (a solid raised disc passed as a rim). These measure what was asked instead:
//   * overall bounds (X, Y, Z), kept separate from
//   * the centre thickness: the solid's height straight up through the centre, from the bottom of the object, and
//   * the rim: the highest top within the outer band of the disc, compared with the centre top (the rim rise), with the whole centre region
//     required to stay at the centre's level, so the raised part is an annular edge around a lower centre, not a disc covering it.
// These are not a general geometry validator.
import { bounds, measureRound, readTriangles, topAt } from "../src/build/model-geometry.js";

export { bounds, readTriangles, topAt };
export const measureCoaster = (stl, options) => measureRound(stl, options);

/**
 * The requested-design checks for a round coaster with a raised rim: diameter, centre (base) thickness, and a raised annular edge around a
 * lower centre. Each check is { name, pass, measured, expected }. Overall height is reported, never used as thickness.
 */
export function coasterDesignChecks(stl, { diameter, centreThickness, minRimRise = 0.5, diameterTolerance = 1.5, thicknessTolerance = 0.3 }) {
  const m = measureCoaster(stl);
  if (!m) return { measured: null, checks: [{ name: "the STL has triangles", pass: false, measured: null, expected: "a surface" }] };
  const near = (value, target, tolerance) => value != null && Math.abs(value - target) <= tolerance;
  const checks = [
    { name: `diameter about ${diameter} mm (X and Y)`, pass: near(m.diameter[0], diameter, diameterTolerance) && near(m.diameter[1], diameter, diameterTolerance), measured: m.diameter, expected: `${diameter} ± ${diameterTolerance}` },
    { name: `centre (base) thickness about ${centreThickness} mm`, pass: near(m.centreThickness, centreThickness, thicknessTolerance), measured: m.centreThickness, expected: `${centreThickness} ± ${thicknessTolerance}` },
    { name: `a raised edge: the rim rises at least ${minRimRise} mm above the centre`, pass: m.rimRise != null && m.rimRise >= minRimRise, measured: m.rimRise, expected: `>= ${minRimRise}` },
    { name: "the raised part is an annular edge around a lower centre (the centre region stays at the centre's level)", pass: m.centreFlat && m.rimRise != null && m.rimRise >= minRimRise, measured: { centreFlat: m.centreFlat, rimRise: m.rimRise }, expected: "centre flat and lower than the rim" },
  ];
  return { measured: { bounds: m.bounds, overallHeight: m.overallHeight, centreThickness: m.centreThickness, rimTop: m.rimTop, rimRise: m.rimRise, centreFlat: m.centreFlat }, checks };
}
