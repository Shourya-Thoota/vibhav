/* ==========================================================================
   Buddy shape geometry, in a 100x100 drawing centred on (50, 50).

   The lobed shapes (Cloud, Puff, Bloom) are the outline of a ring of overlapping circles: each lobe is an arc of its own circle, from
   the dip it shares with the lobe before to the dip it shares with the lobe after. The lobes differ slightly in size, so the outline
   reads as hand-pressed clay rather than a stamped gear. Everything is computed once, when the module loads; nothing here runs per frame.

   Each shape also says where the two capsule eyes sit and how big they are, so the face fits the body.
   ========================================================================== */
import { BUDDY_SHAPE_IDS, DEFAULT_BUDDY } from "./buddy-model.js";

const round = (value) => Math.round(value * 100) / 100;

// The outer crossing of two circles (the one farther from the centre of the drawing), or null if they do not cross.
function outerCrossing(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  if (d === 0 || d > a.r + b.r || d < Math.abs(a.r - b.r)) return null;
  const along = (a.r * a.r - b.r * b.r + d * d) / (2 * d);
  const half = Math.sqrt(Math.max(0, a.r * a.r - along * along));
  const mx = a.x + (dx * along) / d;
  const my = a.y + (dy * along) / d;
  const p1 = { x: mx + (-dy * half) / d, y: my + (dx * half) / d };
  const p2 = { x: mx - (-dy * half) / d, y: my - (dx * half) / d };
  const far = (p) => Math.hypot(p.x - 50, p.y - 50);
  return far(p1) >= far(p2) ? p1 : p2;
}

// lobes: how many; reach: how far each lobe's centre sits from the middle; radius: the lobe size; turn: the first lobe's angle in
// degrees (0 = right, 90 = down); wobble: how much the lobe sizes vary.
export function lobedPath({ lobes, reach, radius, turn = -90, wobble = 0.05 }) {
  const circles = Array.from({ length: lobes }, (_, i) => {
    const angle = ((turn + (360 * i) / lobes) * Math.PI) / 180;
    // A fixed, uneven sequence, the same on every load: the clay is lumpy, never random.
    const r = radius * (1 + wobble * Math.sin(i * 2.399 + 0.7));
    return { x: 50 + reach * Math.cos(angle), y: 50 + reach * Math.sin(angle), r };
  });
  const dips = circles.map((circle, i) => outerCrossing(circle, circles[(i + 1) % lobes]));
  if (dips.some((dip) => !dip)) throw new Error("buddy-shapes: adjacent lobes must overlap");
  // Lobe i runs from dip i-1 to dip i along its own circle, the long way round (through its outermost point).
  const start = dips[lobes - 1];
  let d = `M${round(start.x)} ${round(start.y)}`;
  circles.forEach((circle, i) => {
    const from = dips[(i - 1 + lobes) % lobes];
    const to = dips[i];
    const a1 = Math.atan2(from.y - circle.y, from.x - circle.x);
    let a2 = Math.atan2(to.y - circle.y, to.x - circle.x);
    while (a2 <= a1) a2 += Math.PI * 2;
    const large = a2 - a1 > Math.PI ? 1 : 0;
    d += `A${round(circle.r)} ${round(circle.r)} 0 ${large} 1 ${round(to.x)} ${round(to.y)}`;
  });
  return `${d}Z`;
}

// eyes: centre (x, y) of the pair, gap between the two centres, each capsule's width and height, and its tilt in degrees.
export const BUDDY_GEOMETRY = {
  cloud: {
    path: lobedPath({ lobes: 6, reach: 23.5, radius: 17, turn: -100 }),
    eyes: { x: 53, y: 45, gap: 16, width: 8.6, height: 23, tilt: -6 },
  },
  puff: {
    path: lobedPath({ lobes: 5, reach: 21, radius: 19.5, turn: -90, wobble: 0.04 }),
    eyes: { x: 52, y: 46, gap: 15.5, width: 8.4, height: 22, tilt: -6 },
  },
  bloom: {
    path: lobedPath({ lobes: 8, reach: 28, radius: 13, turn: -90, wobble: 0.06 }),
    eyes: { x: 52, y: 46, gap: 14.5, width: 8, height: 20, tilt: -6 },
  },
  blob: {
    path: "M51 10C70 9 88 22 90 43C92 64 80 86 56 90C33 94 12 81 10 58C8 36 26 11 51 10Z",
    eyes: { x: 53, y: 45, gap: 16, width: 8.6, height: 23, tilt: -6 },
  },
  bean: {
    path: "M22 30C30 18 47 20 58 24C70 28 86 30 90 46C94 63 80 80 60 79C46 78 39 84 26 82C10 79 4 64 8 49C10 41 15 37 22 30Z",
    eyes: { x: 51, y: 49, gap: 14.5, width: 8, height: 18, tilt: -6 },
  },
};

export const buddyGeometry = (shape) => BUDDY_GEOMETRY[BUDDY_SHAPE_IDS.includes(shape) ? shape : DEFAULT_BUDDY.shape] ?? BUDDY_GEOMETRY.cloud;
