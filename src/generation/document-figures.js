// Figures in generated documents: what the writer may ask for, and the ones drawn here in code.
//
// A document plan can place figures in its sections. Each one is one of:
//   illustration  a picture the image model makes from a prompt (document-assets.js; it uses the person's image allowance);
//   chart         bar, line or pie chart from numbers the writer supplies, drawn here exactly, never by an image model;
//   diagram       a flow (steps in order) or a cycle (steps that loop back), drawn here with the writer's exact labels;
//   existing      an image already in this conversation, named by the handle it was offered under ("image-1").
// Exact labels, numbers and orders matter for charts and diagrams, so they are drawn by code: an image model would misspell labels and
// invent values. Text is set with the bundled Liberation Sans (assets/fonts), so a figure looks the same on any server.
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "assets", "fonts");
const FONT_REGULAR = path.join(FONT_DIR, "LiberationSans-Regular.ttf");
const FONT_BOLD = path.join(FONT_DIR, "LiberationSans-Bold.ttf");
// Labels come only from the bundled fonts; this also keeps fontconfig from looking for (and warning about) a system configuration.
process.env.FONTCONFIG_FILE ??= path.join(FONT_DIR, "fonts.conf");

export const FIGURE_KINDS = new Set(["illustration", "chart", "diagram", "existing"]);
export const CHART_TYPES = new Set(["bar", "line", "pie"]);
export const DIAGRAM_TYPES = new Set(["flow", "cycle"]);
export const MAX_FIGURES_PER_DOCUMENT = 8;
export const MAX_ILLUSTRATIONS_PER_DOCUMENT = 4;

const INK = "#1f2a37";
const MUTED = "#5b6b7d";
const GRID = "#d5dce5";
const PALETTE = ["#12355b", "#0c6a7d", "#c2410c", "#6d28d9", "#15803d", "#b45309"];

function figureError(message) {
  return Object.assign(new Error(message), { status: 502, code: "document-content-invalid" });
}

const cleanText = (value, limit) => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit) : "");

/**
 * One figure from the writer, checked and trimmed, or null when it can't be used. An unusable figure is dropped rather than failing the
 * document: the text still stands without it, and the reply says how many figures were left out.
 */
export function validateFigure(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !FIGURE_KINDS.has(raw.kind)) return null;
  const normalizedCaption = cleanText(raw.caption, 1200);
  // Keep whole sentences where possible. Otherwise show a marked omission
  // instead of letting the reader mistake a cut sentence for complete prose.
  const captionLimit = 240;
  const shortened = normalizedCaption.slice(0, captionLimit + 1);
  const sentence = shortened.match(/^.*[.!?](?=\s)/u)?.[0];
  const caption = normalizedCaption.length <= captionLimit ? normalizedCaption
    : sentence || shortened.slice(0, shortened.lastIndexOf(" ") > 0 ? shortened.lastIndexOf(" ") : captionLimit).trimEnd() + "…";
  const alt = cleanText(raw.alt, 300) || caption;
  const base = { kind: raw.kind, caption, alt };
  if (raw.kind === "illustration") {
    const prompt = cleanText(raw.prompt, 800);
    return prompt.length >= 8 ? { ...base, prompt } : null;
  }
  if (raw.kind === "existing") {
    const ref = cleanText(raw.ref, 20).toLowerCase();
    return /^image-\d{1,2}$/.test(ref) ? { ...base, ref } : null;
  }
  if (raw.kind === "chart") {
    const chart = raw.chart;
    if (!chart || !CHART_TYPES.has(chart.type) || !Array.isArray(chart.labels) || !Array.isArray(chart.series)) return null;
    const labels = chart.labels.slice(0, 12).map((label) => cleanText(String(label ?? ""), 40));
    const series = chart.series.slice(0, chart.type === "pie" ? 1 : 4).map((entry) => ({
      name: cleanText(entry?.name, 40),
      values: Array.isArray(entry?.values) ? entry.values.slice(0, labels.length).map(Number) : [],
    }));
    if (labels.length < 1 || labels.some((label) => !label) || !series.length) return null;
    if (series.some((entry) => entry.values.length !== labels.length || entry.values.some((value) => !Number.isFinite(value)))) return null;
    if (chart.type === "pie" && (series[0].values.some((value) => value < 0) || series[0].values.every((value) => value === 0))) return null;
    return { ...base, chart: { type: chart.type, title: cleanText(chart.title, 80), labels, series, xLabel: cleanText(chart.xLabel, 50), yLabel: cleanText(chart.yLabel, 50) } };
  }
  const diagram = raw.diagram;
  if (!diagram || !DIAGRAM_TYPES.has(diagram.type) || !Array.isArray(diagram.nodes)) return null;
  const nodes = diagram.nodes.slice(0, 10).map((node) => cleanText(String(node ?? ""), 60)).filter(Boolean);
  if (nodes.length < 2) return null;
  return { ...base, diagram: { type: diagram.type, title: cleanText(diagram.title, 80), nodes } };
}

/** A section's figures, validated, with document-wide limits applied by the caller (validateDocumentPlan). */
export function validateFigures(list) {
  return Array.isArray(list) ? list.slice(0, MAX_FIGURES_PER_DOCUMENT).map(validateFigure).filter(Boolean) : [];
}

// ---- drawing -------------------------------------------------------------------------------------------------------------------------

const W = 1600;
const H = 1000;

const escapeMarkup = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A text label as a transparent PNG, set in the bundled font and wrapped to maxWidth. */
async function label(text, { size = 26, bold = false, color = INK, maxWidth = 600, align = "left" } = {}) {
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${color}">${escapeMarkup(text)}</span>`,
      font: `Liberation Sans ${bold ? "Bold " : ""}${size}`,
      fontfile: bold ? FONT_BOLD : FONT_REGULAR,
      width: Math.max(20, Math.round(maxWidth)),
      align,
      rgba: true,
      wrap: "word",
    },
  }).png().toBuffer({ resolveWithObject: true });
  return { input: data, width: info.width, height: info.height };
}

const clampPosition = (value, size, limit) => Math.max(0, Math.min(Math.round(value), limit - size));

/** Places a label: anchor "start" (left edge at x), "middle" or "end"; vertical "top" or "middle" around y. */
function place(item, x, y, { anchor = "start", vertical = "top" } = {}) {
  const left = anchor === "middle" ? x - item.width / 2 : anchor === "end" ? x - item.width : x;
  const top = vertical === "middle" ? y - item.height / 2 : y;
  return { input: item.input, left: clampPosition(left, item.width, W), top: clampPosition(top, item.height, H) };
}

async function finish(svgBody, overlays, height = H) {
  const h = Math.max(300, Math.min(H, Math.round(height)));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}"><rect width="100%" height="100%" fill="#ffffff"/>${svgBody}</svg>`;
  const visible = overlays.filter((item) => item.top < h).map((item) => ({ ...item, top: Math.min(item.top, h - 1) }));
  // Flattened onto white: an opaque figure embeds as one image (no separate alpha mask) and prints the same everywhere.
  const composed = await sharp(Buffer.from(svg)).composite(visible).png().toBuffer();
  const buffer = await sharp(composed).flatten({ background: "#ffffff" }).png({ compressionLevel: 9 }).toBuffer();
  return { buffer, mimeType: "image/png", width: W, height: h };
}

function niceStep(range) {
  const rough = range / 5;
  const power = 10 ** Math.floor(Math.log10(rough || 1));
  const scaled = rough / power;
  return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * power;
}

const formatNumber = (value) => (Math.abs(value) >= 1000 ? value.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(Number(value.toFixed(2))));

async function legend(series, x, y, overlays, parts) {
  let cursor = x;
  for (const [index, entry] of series.entries()) {
    const color = PALETTE[index % PALETTE.length];
    parts.push(`<rect x="${cursor}" y="${y + 6}" width="22" height="22" rx="4" fill="${color}"/>`);
    const text = await label(entry.name || `Series ${index + 1}`, { size: 22, color: MUTED, maxWidth: 260 });
    overlays.push(place(text, cursor + 32, y + 17, { vertical: "middle" }));
    cursor += 32 + text.width + 36;
  }
}

async function drawAxesChart(chart) {
  const overlays = [];
  const parts = [];
  const left = 170;
  const right = W - 70;
  const top = chart.title ? 150 : 90;
  const bottom = H - 190;
  if (chart.title) overlays.push(place(await label(chart.title, { size: 34, bold: true, maxWidth: W - 200, align: "centre" }), W / 2, 40, { anchor: "middle" }));
  const values = chart.series.flatMap((entry) => entry.values);
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (min === max) max = min + 1;
  const step = niceStep(max - min);
  min = Math.floor(min / step) * step;
  max = Math.ceil(max / step) * step;
  const y = (value) => bottom - ((value - min) / (max - min)) * (bottom - top);
  for (let tick = min; tick <= max + step / 2; tick += step) {
    parts.push(`<line x1="${left}" y1="${y(tick)}" x2="${right}" y2="${y(tick)}" stroke="${tick === 0 ? MUTED : GRID}" stroke-width="${tick === 0 ? 3 : 2}"/>`);
    overlays.push(place(await label(formatNumber(tick), { size: 22, color: MUTED, maxWidth: 140, align: "right" }), left - 16, y(tick), { anchor: "end", vertical: "middle" }));
  }
  const band = (right - left) / chart.labels.length;
  for (const [index, name] of chart.labels.entries()) {
    const text = await label(name, { size: 22, color: INK, maxWidth: Math.max(80, band - 12), align: "centre" });
    overlays.push(place(text, left + band * index + band / 2, bottom + 16, { anchor: "middle" }));
  }
  if (chart.type === "bar") {
    const groupWidth = band * 0.72;
    const barWidth = groupWidth / chart.series.length;
    for (const [seriesIndex, entry] of chart.series.entries()) {
      for (const [index, value] of entry.values.entries()) {
        const x = left + band * index + (band - groupWidth) / 2 + barWidth * seriesIndex;
        const top0 = Math.min(y(value), y(0));
        const height = Math.max(2, Math.abs(y(value) - y(0)));
        parts.push(`<rect x="${x + 3}" y="${top0}" width="${Math.max(4, barWidth - 6)}" height="${height}" rx="4" fill="${PALETTE[seriesIndex % PALETTE.length]}"/>`);
      }
    }
  } else {
    for (const [seriesIndex, entry] of chart.series.entries()) {
      const color = PALETTE[seriesIndex % PALETTE.length];
      const points = entry.values.map((value, index) => `${left + band * index + band / 2},${y(value)}`);
      parts.push(`<polyline points="${points.join(" ")}" fill="none" stroke="${color}" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/>`);
      for (const point of points) { const [cx, cy] = point.split(","); parts.push(`<circle cx="${cx}" cy="${cy}" r="9" fill="#ffffff" stroke="${color}" stroke-width="5"/>`); }
    }
  }
  if (chart.yLabel) overlays.push(place(await label(chart.yLabel, { size: 22, color: MUTED, maxWidth: 300 }), 24, top - 50));
  if (chart.xLabel) overlays.push(place(await label(chart.xLabel, { size: 22, color: MUTED, maxWidth: 600, align: "centre" }), (left + right) / 2, H - 110, { anchor: "middle" }));
  if (chart.series.length > 1 || chart.series[0].name) await legend(chart.series, left, H - 70, overlays, parts);
  return finish(parts.join(""), overlays);
}

async function drawPie(chart) {
  const overlays = [];
  const parts = [];
  if (chart.title) overlays.push(place(await label(chart.title, { size: 34, bold: true, maxWidth: W - 200, align: "centre" }), W / 2, 40, { anchor: "middle" }));
  const values = chart.series[0].values;
  const total = values.reduce((sum, value) => sum + value, 0);
  const cx = 520;
  const cy = 540;
  const r = 340;
  let angle = -Math.PI / 2;
  for (const [index, value] of values.entries()) {
    const sweep = (value / total) * Math.PI * 2;
    const color = PALETTE[index % PALETTE.length];
    if (sweep >= Math.PI * 2 - 1e-9) parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`);
    else if (sweep > 0) {
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep);
      const y2 = cy + r * Math.sin(angle + sweep);
      parts.push(`<path d="M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${x2},${y2} Z" fill="${color}" stroke="#ffffff" stroke-width="4"/>`);
    }
    angle += sweep;
  }
  let rowY = 260;
  for (const [index, name] of chart.labels.entries()) {
    parts.push(`<rect x="980" y="${rowY}" width="28" height="28" rx="5" fill="${PALETTE[index % PALETTE.length]}"/>`);
    const percent = total ? ((values[index] / total) * 100).toFixed(values[index] / total < 0.1 ? 1 : 0) : "0";
    overlays.push(place(await label(`${name}: ${percent}%`, { size: 26, maxWidth: 560 }), 1024, rowY + 14, { vertical: "middle" }));
    rowY += 52;
  }
  return finish(parts.join(""), overlays);
}

const arrowHead = `<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${MUTED}"/></marker></defs>`;

async function drawFlow(diagram) {
  const overlays = [];
  const parts = [arrowHead];
  const top = diagram.title ? 140 : 70;
  if (diagram.title) overlays.push(place(await label(diagram.title, { size: 34, bold: true, maxWidth: W - 200, align: "centre" }), W / 2, 40, { anchor: "middle" }));
  const perRow = diagram.nodes.length <= 4 ? diagram.nodes.length : diagram.nodes.length <= 6 ? 3 : 4;
  const rows = Math.ceil(diagram.nodes.length / perRow);
  const gapX = 90;
  const boxW = (W - 120 - gapX * (perRow - 1)) / perRow;
  const rowH = Math.min(260, (H - top - 60) / rows);
  const boxH = Math.min(170, rowH - 80);
  const centers = diagram.nodes.map((_, index) => {
    const row = Math.floor(index / perRow);
    const column = row % 2 === 0 ? index % perRow : perRow - 1 - (index % perRow);
    return { x: 60 + column * (boxW + gapX) + boxW / 2, y: top + row * rowH + boxH / 2 + 20, row };
  });
  for (const [index, node] of diagram.nodes.entries()) {
    const { x, y } = centers[index];
    parts.push(`<rect x="${x - boxW / 2}" y="${y - boxH / 2}" width="${boxW}" height="${boxH}" rx="18" fill="#eef3f8" stroke="${PALETTE[0]}" stroke-width="3"/>`);
    const step = await label(String(index + 1), { size: 22, bold: true, color: PALETTE[1], maxWidth: 60 });
    overlays.push(place(step, x - boxW / 2 + 18, y - boxH / 2 + 12));
    overlays.push(place(await label(node, { size: 26, maxWidth: boxW - 40, align: "centre" }), x, y + 8, { anchor: "middle", vertical: "middle" }));
    const next = centers[index + 1];
    if (!next) continue;
    if (next.row === centers[index].row) {
      const direction = next.x > x ? 1 : -1;
      parts.push(`<line x1="${x + direction * (boxW / 2 + 8)}" y1="${y}" x2="${next.x - direction * (boxW / 2 + 12)}" y2="${y}" stroke="${MUTED}" stroke-width="4" marker-end="url(#arrow)"/>`);
    } else {
      parts.push(`<line x1="${x}" y1="${y + boxH / 2 + 8}" x2="${next.x}" y2="${next.y - boxH / 2 - 12}" stroke="${MUTED}" stroke-width="4" marker-end="url(#arrow)"/>`);
    }
  }
  const last = centers[centers.length - 1];
  return finish(parts.join(""), overlays, last.y + boxH / 2 + 50);
}

async function drawCycle(diagram) {
  const overlays = [];
  const parts = [arrowHead];
  if (diagram.title) overlays.push(place(await label(diagram.title, { size: 34, bold: true, maxWidth: W - 200, align: "centre" }), W / 2, 40, { anchor: "middle" }));
  const count = diagram.nodes.length;
  const cx = W / 2;
  const cy = diagram.title ? 560 : 520;
  const rx = 560;
  const ry = 330;
  const boxW = count > 6 ? 280 : 330;
  const boxH = 120;
  const points = diagram.nodes.map((_, index) => {
    const angle = -Math.PI / 2 + (index / count) * Math.PI * 2;
    return { angle, x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
  });
  // Arrows run along the ellipse between neighbouring boxes, clockwise, and the last one returns to the first. Each starts and ends just
  // outside the boxes it joins (found by walking the arc), so no arrowhead is hidden under a box.
  const at = (angle) => ({ x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
  const outside = (point, box, margin) => Math.abs(point.x - box.x) > boxW / 2 + margin || Math.abs(point.y - box.y) > boxH / 2 + margin;
  for (let index = 0; index < count; index += 1) {
    const fromBox = points[index];
    const toBox = points[(index + 1) % count];
    const from = fromBox.angle;
    const to = toBox.angle + (index + 1 === count ? Math.PI * 2 : 0);
    let a = from;
    while (a < to && !outside(at(a), fromBox, 6)) a += 0.004;
    let b = to;
    while (b > a && !outside(at(b), toBox, 16)) b -= 0.004;
    if (b - a < 0.02) continue;
    const start = at(a);
    const end = at(b);
    parts.push(`<path d="M${start.x},${start.y} A${rx},${ry} 0 0 1 ${end.x},${end.y}" fill="none" stroke="${MUTED}" stroke-width="4" marker-end="url(#arrow)"/>`);
  }
  for (const [index, node] of diagram.nodes.entries()) {
    const { x, y } = points[index];
    parts.push(`<rect x="${x - boxW / 2}" y="${y - boxH / 2}" width="${boxW}" height="${boxH}" rx="18" fill="#eef3f8" stroke="${PALETTE[0]}" stroke-width="3"/>`);
    overlays.push(place(await label(node, { size: 24, maxWidth: boxW - 30, align: "centre" }), x, y, { anchor: "middle", vertical: "middle" }));
  }
  return finish(parts.join(""), overlays);
}

/** Draws a validated chart or diagram figure as a PNG. Illustrations and existing images are not drawn here. */
export async function drawFigure(figure) {
  if (figure?.kind === "chart") return figure.chart.type === "pie" ? drawPie(figure.chart) : drawAxesChart(figure.chart);
  if (figure?.kind === "diagram") return figure.diagram.type === "cycle" ? drawCycle(figure.diagram) : drawFlow(figure.diagram);
  throw figureError("Only charts and diagrams are drawn in code.");
}

/**
 * Every figure in a plan, numbered in reading order: { key, number, sectionIndex, figure }. The key ("fig-1") is how rendered assets are
 * matched to their place in the document; the number is the "Figure N" the text refers to.
 */
export function planFigures(plan) {
  const out = [];
  for (const [sectionIndex, section] of (plan?.sections ?? []).entries()) {
    for (const figure of section.figures ?? []) out.push({ key: `fig-${out.length + 1}`, number: out.length + 1, sectionIndex, figure });
  }
  return out;
}

/** Formats that can carry images. Figures are not made for the others (Markdown, text, CSV, JSON), so nothing is spent on them. */
export const IMAGE_FORMATS = new Set(["pdf", "docx", "pptx", "html"]);

export const FONT_FILES = Object.freeze({ regular: FONT_REGULAR, bold: FONT_BOLD });

// Why a figure was left out, in words the reply and the document can use. Never a provider or model name.
export const OMITTED_REASONS = Object.freeze({
  "images-off": "pictures are off for this conversation",
  "allowance": "the image allowance for this period is used up",
  "failed": "the image could not be created",
  "missing": "the image it refers to is no longer available",
});

/** The note printed where a figure could not be included, so the text's "Figure N" never points at nothing. */
export function omittedFigureNote(number, reason) {
  return `Figure ${number} is not included: ${OMITTED_REASONS[reason] ?? OMITTED_REASONS.failed}.`;
}
