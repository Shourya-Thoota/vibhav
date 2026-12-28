import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PLANNED_CONNECTORS } from "../frontend/src/components/extensions/planned-connectors.js";
import { PLAIN_SERVICE_NAMES } from "../frontend/src/components/extensions/connector-directory.js";
import { resolveServiceLogoId } from "../frontend/src/components/extensions/service-logo-id.js";
import { monogram, logoUrl } from "../frontend/src/components/extensions/logo-registry.js";
import { sanitizeSvg } from "../scripts/logos/sanitize-svg.mjs";

// The connector marks: the services' own artwork, bundled and sanitized, one registry, and an honest monogram where
// no permitted mark exists (frontend/src/assets/logos/SOURCES.md).

const DIR = path.resolve("frontend/src/assets/logos");
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
const files = fs.readdirSync(DIR).filter((f) => /\.(svg|png)$/.test(f));
const src = (p) => fs.readFileSync(path.resolve(p), "utf8");

test("every connector in the directory, available or planned, has an entry, and every entry says what it is", () => {
  const ids = new Set([...Object.keys(PLAIN_SERVICE_NAMES), ...PLANNED_CONNECTORS.map((c) => c.id)].map(resolveServiceLogoId));
  for (const id of ids) assert.ok(manifest[id], `${id} is in the manifest`);
  for (const [id, entry] of Object.entries(manifest)) {
    assert.ok(["official", "fallback", "product"].includes(entry.status), `${id}: known status`);
    if (entry.status === "official") {
      assert.match(entry.source, /^https:\/\//, `${id}: an official mark names the file it came from`);
      assert.match(entry.retrieved, /^\d{4}-\d{2}-\d{2}$/, `${id}: and when`);
      assert.ok(files.includes(entry.file), `${id}: and is bundled`);
    } else {
      assert.equal(entry.file, undefined, `${id}: a ${entry.status} entry has no bundled file`);
      if (entry.status === "fallback") assert.ok(entry.reason, `${id}: a fallback says why`);
    }
  }
  for (const file of files) assert.ok(Object.values(manifest).some((e) => e.file === file), `${file} is listed in the manifest`);
  assert.equal(manifest.weather.status, "product", "VibhavGPT's own services keep their own icons");
  assert.equal(manifest.web_search.status, "product");
});

test("bundled SVGs are already sanitized: no scripts, styles, links, images or external references", () => {
  for (const file of files.filter((f) => f.endsWith(".svg"))) {
    const svg = fs.readFileSync(path.join(DIR, file), "utf8");
    assert.equal(sanitizeSvg(svg), svg, `${file} is unchanged by the sanitizer`);
    assert.doesNotMatch(svg, /<(script|style|foreignObject|image|a|iframe)\b|\son\w+=|javascript:|xlink:|href="(?!#)|url\((?!#)/i, file);
    assert.match(svg, /^<svg[^>]* viewBox="[^"]+"/, `${file} keeps a viewBox`);
  }
});

test("bundled PNGs are real PNGs of at most 192px, and the whole set stays small", () => {
  let bytes = 0;
  for (const file of files) {
    const buf = fs.readFileSync(path.join(DIR, file));
    bytes += buf.length;
    if (!file.endsWith(".png")) continue;
    assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${file} is a PNG`);
    assert.ok(buf.readUInt32BE(16) <= 192 && buf.readUInt32BE(20) <= 192, `${file} is at most 192px`);
  }
  assert.ok(bytes < 1.5 * 1024 * 1024, `the set is ${Math.round(bytes / 1024)} KB`);
});

test("one registry: ServiceLogo draws no third-party mark itself and loads nothing from another site", () => {
  const logo = src("frontend/src/components/extensions/ServiceLogo.jsx");
  const registry = src("frontend/src/components/extensions/logo-registry.js");
  assert.match(logo, /from "\.\/logo-registry\.js"/);
  assert.match(registry, /import\.meta\.glob\("\.\.\/\.\.\/assets\/logos\/\*\.\{svg,png\}"/);
  for (const text of [logo, registry]) assert.doesNotMatch(text, /https?:\/\//, "no remote logo");
  // The only drawn marks left are VibhavGPT's own.
  assert.deepEqual([...logo.matchAll(/id === "([\w]+)"/g)].map((m) => m[1]).sort(), ["weather", "web", "web_search"]);
  assert.match(logo, /role="img" aria-label=\{label\}/, "every mark is named for assistive technology");
  // Outside Vite there are no bundled files: every logo is the monogram, never a broken image.
  assert.equal(logoUrl("gmail"), null);
});

test("a service without a permitted mark shows a plain monogram of its name", () => {
  assert.equal(monogram("Google Workspace"), "GW");
  assert.equal(monogram("npm"), "N");
  assert.equal(monogram("X (Twitter)"), "XT");
  assert.equal(monogram(""), "?");
  const logo = src("frontend/src/components/extensions/ServiceLogo.jsx");
  assert.match(logo, /service-logo--monogram[\s\S]*data-fallback="true"[\s\S]*\{monogram\(label\)\}/);
});

test("in the dark sky a mark sits on a light tile instead of being recoloured", () => {
  const theme = src("frontend/src/theme/vibhav.css");
  assert.equal((theme.match(/--logo-tile:/g) || []).length, 2, "a tile colour for each sky");
  const css = src("frontend/src/components/extensions/extensions.css");
  assert.match(css, /\.service-logo--asset \{[^}]*background: var\(--logo-tile\)/);
  assert.match(css, /\.service-logo--asset img \{[^}]*object-fit: contain/);
  assert.doesNotMatch(css, /\.service-logo[^{]*\{[^}]*filter:/, "no filter changes a mark's colours");
});
