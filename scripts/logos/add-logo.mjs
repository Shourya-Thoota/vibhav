// Adds or replaces one bundled connector mark, sanitized, and records where it came from in the manifest.
// usage: node scripts/logos/add-logo.mjs <id> <downloaded file (.svg or .png)> <source url> [guidelines url]
// A PNG larger than 192px is scaled down with macOS `sips`; elsewhere, scale it before adding. Review the result on the
// contact sheet in light and dark before committing, and read frontend/src/assets/logos/SOURCES.md first.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { sanitizeSvg } from "./sanitize-svg.mjs";

const [id, file, source, guidelines] = process.argv.slice(2);
if (!id || !file || !/^https:\/\//.test(source || "")) {
  console.error("usage: node scripts/logos/add-logo.mjs <id> <file> <https source url> [guidelines url]");
  process.exit(2);
}
const DIR = path.resolve("frontend/src/assets/logos");
const buf = fs.readFileSync(file);
const png = buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
if (!png && !/<svg[\s>]/i.test(buf.toString("utf8"))) throw new Error("not an SVG or a PNG");
for (const ext of ["svg", "png"]) fs.rmSync(path.join(DIR, `${id}.${ext}`), { force: true });
const target = path.join(DIR, `${id}.${png ? "png" : "svg"}`);
if (png) {
  fs.writeFileSync(target, buf);
  if (buf.readUInt32BE(16) > 192) execFileSync("sips", ["-Z", "192", target], { stdio: "ignore" });
} else fs.writeFileSync(target, sanitizeSvg(buf.toString("utf8")));
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
manifest[id] = { file: path.basename(target), status: "official", retrieved: new Date().toISOString().slice(0, 10), source, ...(guidelines ? { guidelines } : {}) };
const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(path.join(DIR, "manifest.json"), JSON.stringify(sorted, null, 1) + "\n");
console.log(`added ${path.relative(process.cwd(), target)}`);
