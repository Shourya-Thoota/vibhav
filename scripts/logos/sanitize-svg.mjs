// A strict allowlist sanitizer for downloaded logo SVGs. Keeps shapes, gradients, clips and masks; drops scripts, styles
// (simple class rules are inlined first), foreign objects, images, links, animation, event handlers, external references
// and CSS custom properties (their fallback value is kept). The root keeps its viewBox and loses width and height.
// Used by scripts/logos/add-logo.mjs and test/service-logos.test.js.
const KEEP = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "defs", "lineargradient", "radialgradient", "stop", "clippath", "mask", "use", "symbol"]);
const DROP_WITH_CONTENT = new Set(["script", "style", "foreignobject", "image", "metadata", "title", "desc", "animate", "animatetransform", "animatemotion", "set", "iframe", "audio", "video", "font", "font-face", "filter", "pattern"]);
const ATTRS = new Set(["id", "d", "fill", "fill-rule", "clip-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity", "stroke-dasharray", "opacity", "transform", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "fr", "width", "height", "points", "viewbox", "xmlns", "clip-path", "mask", "offset", "stop-color", "stop-opacity", "gradientunits", "gradienttransform", "spreadmethod", "maskunits", "maskcontentunits", "clippathunits", "preserveaspectratio", "href", "xlink:href", "xmlns:xlink"]);
const STYLE_PROPS = new Set(["fill", "fill-rule", "clip-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity", "opacity", "stop-color", "stop-opacity"]);
const CASE = { viewbox: "viewBox", lineargradient: "linearGradient", radialgradient: "radialGradient", clippath: "clipPath", gradientunits: "gradientUnits", gradienttransform: "gradientTransform", spreadmethod: "spreadMethod", maskunits: "maskUnits", maskcontentunits: "maskContentUnits", clippathunits: "clipPathUnits", preserveaspectratio: "preserveAspectRatio" };

const unvar = (value) => value.replace(/var\(\s*--[\w-]+\s*,\s*([^()]*?)\s*\)/g, "$1").replace(/var\(\s*--[\w-]+\s*\)/g, "currentColor");
const safeValue = (value) => !/javascript:|data:|expression\(|@import|<|>/i.test(value) && !/url\(\s*(?!['"]?#)/i.test(value);

export function sanitizeSvg(input) {
  let src = String(input).replace(/<\?xml[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[\s\S]*?>/gi, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  // Inline simple class rules (.a{fill:#000}) before the style element is dropped.
  const classes = {};
  for (const block of src.match(/<style[^>]*>([\s\S]*?)<\/style>/gi) || []) {
    for (const [, sel, body] of block.replace(/<\/?style[^>]*>/gi, "").matchAll(/((?:\.[\w-]+\s*,?\s*)+)\{([^}]*)\}/g)) {
      for (const name of sel.split(",").map((s) => s.trim().replace(/^\./, "")).filter(Boolean)) classes[name] = { ...(classes[name] || {}), ...Object.fromEntries(body.split(";").map((d) => d.split(":").map((x) => x && x.trim())).filter(([k, v]) => k && v)) };
    }
  }
  const out = [];
  let skip = 0;
  for (const token of src.split(/(<[^>]+>)/)) {
    if (!token) continue;
    if (!token.startsWith("<")) { if (!skip && token.trim()) { /* text inside shapes is not drawn; drop it */ } continue; }
    const close = /^<\s*\//.test(token);
    const name = (/^<\s*\/?\s*([\w:-]+)/.exec(token)?.[1] || "").toLowerCase();
    const self = /\/\s*>$/.test(token);
    if (DROP_WITH_CONTENT.has(name)) { if (!self) skip += close ? -1 : 1; continue; }
    if (skip > 0 || !KEEP.has(name)) continue;
    const tag = CASE[name] || name;
    if (close) { out.push(`</${tag}>`); continue; }
    const attrs = {};
    for (const [, rawKey, , v1, v2, v3] of token.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      const key = rawKey.toLowerCase();
      let value = unvar(v1 ?? v2 ?? v3 ?? "");
      if (key === "class") { for (const c of value.split(/\s+/)) for (const [k, v] of Object.entries(classes[c] || {})) if (STYLE_PROPS.has(k) && safeValue(v)) attrs[k] = unvar(v); continue; }
      if (key === "style") { for (const d of value.split(";")) { const [k, v] = d.split(":").map((x) => x && x.trim()); if (k && v && STYLE_PROPS.has(k.toLowerCase()) && safeValue(v)) attrs[k.toLowerCase()] = unvar(v); } continue; }
      if (key.startsWith("on") || !ATTRS.has(key) || !safeValue(value)) continue;
      if ((key === "href" || key === "xlink:href") && !value.startsWith("#")) continue;
      attrs[key === "xlink:href" ? "href" : key] = value; // SVG 2 href: no namespace prefix to leave unbound
    }
    if (name === "svg" && !out.length) {
      if (!attrs.viewbox && attrs.width && attrs.height) attrs.viewbox = `0 0 ${parseFloat(attrs.width)} ${parseFloat(attrs.height)}`;
      delete attrs.width; delete attrs.height; delete attrs["xmlns:xlink"];
      attrs.xmlns = "http://www.w3.org/2000/svg";
    }
    if (name === "use" && !attrs.href) continue;
    const text = Object.entries(attrs).map(([k, v]) => `${CASE[k] || k}="${v.replace(/"/g, "&quot;")}"`).join(" ");
    out.push(`<${tag}${text ? " " + text : ""}${self ? "/>" : ">"}`);
  }
  const svg = out.join("");
  if (!/^<svg[\s>]/.test(svg) || !/<\/svg>$/.test(svg)) throw new Error("not a single svg element after sanitizing");
  if (!/viewBox="[^"]+"/.test(svg.slice(0, 300))) throw new Error("no viewBox");
  return svg;
}
