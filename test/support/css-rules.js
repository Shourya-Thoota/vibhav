// CSS read as rules, not as text (2026-11-26): tests check a selector's declared properties, so formatting, the order of declarations and
// comments cannot break them. Parsed with PostCSS (already installed with the frontend). This reads what a stylesheet declares; how a
// browser lays it out is for the browser tests.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const postcss = createRequire(new URL("../../frontend/package.json", import.meta.url))("postcss");

export const readCss = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

/**
 * The declarations of `selector` (one exact selector from a rule's comma-separated list) as { property: value }, merged in source order.
 * `media`: only rules inside an @media whose params equal it; null (default) only rules outside any @media.
 */
export function declarations(css, selector, { media = null } = {}) {
  const out = {};
  postcss.parse(css).walkRules((rule) => {
    const parentMedia = rule.parent?.type === "atrule" && rule.parent.name === "media" ? rule.parent.params.replace(/\s+/g, " ").trim() : null;
    if ((media ?? null) !== (parentMedia ?? null)) return;
    if (!rule.selectors.map((s) => s.replace(/\s+/g, " ").trim()).includes(selector)) return;
    rule.walkDecls((decl) => { if (decl.parent === rule) out[decl.prop] = decl.value.replace(/\s+/g, " ").trim(); });
  });
  return out;
}

/** Every @media params string in a stylesheet. */
export function mediaQueries(css) {
  const found = [];
  postcss.parse(css).walkAtRules("media", (rule) => found.push(rule.params.replace(/\s+/g, " ").trim()));
  return found;
}
