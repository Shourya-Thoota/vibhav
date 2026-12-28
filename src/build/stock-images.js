// Real, openly licensed photos for Build projects (Batch 5, #17).
//
// Before this, Tecton was told to use no images from other sites, and the preview's Content-Security-Policy allows images only from inside the
// document (data: and blob:). A request for "real stock photos" therefore produced hotlinked URLs that the preview blocked, or invented ones
// that did not exist: either way, broken images. Now:
//
//   1. Tecton writes a photo as `stock:<what it shows>` (an <img> src, a CSS url(), or a string in a script): `stock:blue denim jeans`.
//   2. When a version is saved, VibhavGPT looks each one up in Openverse (openly licensed images, commercial use allowed, mature content
//      excluded) and writes the photo's address into the file, plus a CREDITS.md listing each photo's title, creator, licence and source.
//      A photo that cannot be found becomes a designed placeholder (an SVG data URI), and the reply says so.
//   3. The preview fetches only those Openverse thumbnails, on the API, and inlines them as data URIs, so the preview's policy is unchanged:
//      the sandboxed page still makes no network request of its own.
//
// Only the search words leave the server (with a generic client name); never the person's prompt, project or account.

const OPENVERSE = "https://api.openverse.org/v1/images/";
export const STOCK_REFERENCE = /stock:([^"'`()<>\n\\]{2,80})/g;
const HAS_STOCK = /stock:[^"'`()<>\n\\]{2,80}/;
const THUMB = /https:\/\/api\.openverse\.org\/v1\/images\/([0-9a-f-]{36})\/thumb\/?/g;
const CREDIT_LINE = /<!-- openverse:([0-9a-f-]{36}) -->/g;
const USER_AGENT = "VibhavGPT-Build/1.0";
const SEARCH_TIMEOUT_MS = 5_000;
const IMAGE_TIMEOUT_MS = 5_000;
const MAX_QUERIES = 16;
const MAX_IMAGE_BYTES = 1_500_000;
const MAX_INLINED = 24;
const MAX_SEARCH_BYTES = 512_000;
// Outbound calls per minute, for the whole process (Batch 6): searches happen when a version is saved, thumbnails when a preview is
// built. Beyond these a search finds nothing (a placeholder) and a thumbnail is a placeholder, so no person can make the server hammer
// Openverse, and the preview still renders.
export const STOCK_RATE = Object.freeze({ searchesPerMinute: 60, imagesPerMinute: 240 });
export const CREDITS_PATH = "CREDITS.md";

let fetcher = (...args) => globalThis.fetch(...args);
let clock = () => Date.now();
/** Tests replace the network (and, for the rate limit, the clock); production uses fetch. Resets the rate windows and caches. */
export function setStockFetch(fn, { now } = {}) {
  fetcher = fn ?? ((...args) => globalThis.fetch(...args));
  clock = now ?? (() => Date.now());
  windows.search.length = 0;
  windows.image.length = 0;
  searchCache.clear();
  imageCache.clear();
}

const windows = { search: [], image: [] };
/** Takes one call from the minute's budget; false when the budget is spent. */
function allowCall(kind, limit) {
  const list = windows[kind];
  const at = clock();
  while (list.length && at - list[0] >= 60_000) list.shift();
  if (list.length >= limit) return false;
  list.push(at);
  return true;
}

/**
 * The response body, read as it arrives and abandoned (the request cancelled) as soon as it passes `limit` bytes, so a huge or endless
 * body is never held in memory. A declared length over the limit is refused before reading. Returns a Buffer, or null.
 */
export async function readCapped(response, limit) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > limit) { await response.body?.cancel?.().catch(() => {}); return null; }
  if (!response.body?.getReader) {
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > limit ? null : bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

/** The image type the bytes actually are (by their signature), or null: the declared type is never trusted on its own. */
export function sniffImageType(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.subarray(0, 6).toString("ascii") === "GIF87a" || bytes.subarray(0, 6).toString("ascii") === "GIF89a") return "image/gif";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (bytes.subarray(4, 8).toString("ascii") === "ftyp" && /^avi[fs]$/.test(bytes.subarray(8, 12).toString("ascii"))) return "image/avif";
  return null;
}

const searchCache = new Map();
const imageCache = new Map();
const remember = (cache, key, value, cap = 64) => {
  cache.set(key, value);
  if (cache.size > cap) cache.delete(cache.keys().next().value);
  return value;
};

const escapeXml = (text) => String(text).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

/** A designed stand-in for a photo that could not be found: a soft gradient with the subject written on it. A data URI, so the CSP allows it. */
export function placeholderImage(label = "Image") {
  const text = escapeXml(String(label).trim().slice(0, 40) || "Image");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e8edf5"/><stop offset="1" stop-color="#c9d3e3"/></linearGradient></defs><rect width="800" height="600" fill="url(#g)"/><circle cx="400" cy="250" r="56" fill="none" stroke="#8796ad" stroke-width="10"/><path d="M300 400l70-80 50 50 40-35 40 65z" fill="#8796ad"/><text x="400" y="470" font-family="system-ui,sans-serif" font-size="30" fill="#55637a" text-anchor="middle">${text}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// Only plain words leave the server: no symbols, and no run of three or more digits (a phone number, a card, a postcode or an id the
// conversation contained never becomes part of a search). "1950s diner" keeps its decade.
const cleanQuery = (raw) => String(raw).replace(/[^A-Za-z0-9 ,'-]/g, " ").replace(/\d{3,}/g, (digits) => (/^(1[89]|20)\d0$/.test(digits) ? digits : " ")).replace(/\s+/g, " ").trim().slice(0, 60);

// Openverse matches every word, so a specific subject ("dark indigo slim jeans") often finds nothing. The subject is broadened from the
// front, keeping the noun at its end ("slim jeans", then "jeans"), until something is found: at most three searches per subject.
function broader(query) {
  const words = query.split(" ").filter(Boolean);
  const tries = [query];
  if (words.length > 2) tries.push(words.slice(-2).join(" "));
  if (words.length > 1) tries.push(words.at(-1));
  return tries;
}

async function search(query) {
  for (const attempt of broader(query)) {
    const results = await searchOnce(attempt);
    if (results.length) return results;
  }
  return [];
}

async function searchOnce(query) {
  const key = query.toLowerCase();
  if (searchCache.has(key)) return searchCache.get(key);
  if (!allowCall("search", STOCK_RATE.searchesPerMinute)) return [];
  const url = `${OPENVERSE}?q=${encodeURIComponent(query)}&license_type=commercial&mature=false&page_size=8`;
  try {
    const response = await fetcher(url, { headers: { Accept: "application/json", "User-Agent": USER_AGENT }, redirect: "error", signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
    if (!response.ok) { await response.body?.cancel?.().catch(() => {}); return []; }
    const body = await readCapped(response, MAX_SEARCH_BYTES);
    if (!body) return [];
    const data = JSON.parse(body.toString("utf8"));
    const results = (Array.isArray(data?.results) ? data.results : [])
      .filter((item) => /^[0-9a-f-]{36}$/.test(String(item?.id ?? "")))
      .map((item) => ({
        id: item.id,
        title: String(item.title ?? "Untitled").slice(0, 120),
        creator: String(item.creator ?? "Unknown").slice(0, 80),
        license: `${String(item.license ?? "").toUpperCase()}${item.license_version ? ` ${item.license_version}` : ""}`.trim() || "See source",
        source: /^https:\/\//.test(String(item.foreign_landing_url ?? "")) ? String(item.foreign_landing_url) : "",
      }));
    return remember(searchCache, key, results);
  } catch {
    return [];
  }
}

const creditEntry = (photo) => `- ${photo.title} by ${photo.creator}, ${photo.license}${photo.source ? `, ${photo.source}` : ""} <!-- openverse:${photo.id} -->`;

/**
 * Replaces each `stock:<subject>` in the project's text files with a real, openly licensed photo (or a placeholder), and keeps CREDITS.md in
 * step with the photos the project uses. Several references to the same subject get different photos where there are enough.
 * Returns { files, resolved, missing } (missing: the subjects shown as placeholders).
 */
export async function resolveStockImages(files) {
  const queries = new Map();
  for (const file of files) {
    for (const match of String(file.content ?? "").matchAll(STOCK_REFERENCE)) {
      const query = cleanQuery(match[1]);
      if (query && !queries.has(query.toLowerCase()) && queries.size < MAX_QUERIES) queries.set(query.toLowerCase(), query);
    }
  }
  const existingCredits = files.find((file) => file.path.toLowerCase() === CREDITS_PATH.toLowerCase());
  const credits = new Map();
  for (const line of String(existingCredits?.content ?? "").split("\n")) {
    const id = line.match(/<!-- openverse:([0-9a-f-]{36}) -->/)?.[1];
    if (id) credits.set(id, line);
  }
  const found = new Map();
  for (const [key, query] of queries) found.set(key, await search(query));

  const used = new Map();
  const missing = new Set();
  let resolved = 0;
  const swap = (content) => content.replace(STOCK_REFERENCE, (whole, raw) => {
    const query = cleanQuery(raw);
    const results = found.get(query.toLowerCase()) ?? [];
    if (!results.length) { missing.add(query || "image"); return placeholderImage(query); }
    const turn = used.get(query.toLowerCase()) ?? 0;
    used.set(query.toLowerCase(), turn + 1);
    const photo = results[turn % results.length];
    if (!credits.has(photo.id)) credits.set(photo.id, creditEntry(photo));
    resolved += 1;
    return `${OPENVERSE}${photo.id}/thumb/`;
  });

  let next = files.map((file) => (file === existingCredits || !HAS_STOCK.test(String(file.content ?? "")) ? file : { ...file, content: swap(String(file.content)) }));

  // Credits for the photos the project still shows; a photo an edit removed loses its line.
  const referenced = new Set();
  for (const file of next) {
    if (file === existingCredits) continue;
    for (const match of String(file.content ?? "").matchAll(THUMB)) referenced.add(match[1]);
  }
  const lines = [...credits].filter(([id]) => referenced.has(id)).map(([, line]) => line);
  next = next.filter((file) => file !== existingCredits);
  if (lines.length) {
    const content = ["# Photo credits", "", "The photos in this project are openly licensed and found through Openverse. Check each licence before publishing.", "", ...lines, ""].join("\n");
    next.push({ path: existingCredits?.path ?? CREDITS_PATH, content, bytes: Buffer.byteLength(content), type: "text/markdown" });
  }
  next = next.map((file) => ({ ...file, bytes: Buffer.byteLength(String(file.content ?? "")) }));
  return { files: next, resolved, missing: [...missing] };
}

async function thumbnail(id, signal) {
  if (imageCache.has(id)) return imageCache.get(id);
  if (signal?.aborted || !allowCall("image", STOCK_RATE.imagesPerMinute)) return null;
  try {
    const timeout = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
    const response = await fetcher(`${OPENVERSE}${id}/thumb/`, { headers: { "User-Agent": USER_AGENT }, redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const type = String(response.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!response.ok || !/^image\/(?:jpeg|png|webp|gif|avif)$/.test(type)) { await response.body?.cancel?.().catch(() => {}); return null; }
    const bytes = await readCapped(response, MAX_IMAGE_BYTES);
    // The bytes must be the image they claim to be: an HTML page or a script labelled image/png is never inlined.
    if (!bytes?.length || sniffImageType(bytes) !== type) return null;
    return remember(imageCache, id, `data:${type};base64,${bytes.toString("base64")}`, 48);
  } catch {
    return null;
  }
}

const EXTERNAL_IMAGE_ATTR = /(<img\b[^>]*?\bsrc=)(["'])(https?:\/\/[^"']+)\2/gi;
const EXTERNAL_CSS_URL = /url\(\s*(["']?)(https?:\/\/[^"')]+)\1\s*\)/gi;

/**
 * Makes a preview document's images load under the preview's own policy (images only from data: and blob:): Openverse photos are fetched
 * here and inlined; a project's own SVG files are inlined; other external images and unresolved `stock:` references become placeholders.
 * Fonts and scripts from other sites are left as they are (the policy still blocks them). Returns the document text.
 */
export async function inlinePreviewImages(html, files = [], { signal } = {}) {
  let out = String(html);
  const ids = [...new Set([...out.matchAll(THUMB)].map((match) => match[1]))].slice(0, MAX_INLINED);
  const inlined = new Map();
  await Promise.all(ids.map(async (id) => { inlined.set(id, await thumbnail(id, signal)); }));
  out = out.replace(THUMB, (whole, id) => inlined.get(id) ?? placeholderImage("Photo"));
  out = out.replace(STOCK_REFERENCE, (whole, raw) => placeholderImage(cleanQuery(raw)));

  for (const file of files) {
    if (!/\.svg$/i.test(file.path) || !String(file.content ?? "").includes("<svg")) continue;
    const uri = `data:image/svg+xml,${encodeURIComponent(String(file.content))}`;
    const name = file.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(["'(])(?:\\./)?${name}(["')])`, "g"), (whole, open, close) => `${open}${uri}${close}`);
  }
  out = out.replace(EXTERNAL_IMAGE_ATTR, (whole, start, quote) => `${start}${quote}${placeholderImage("Image")}${quote}`);
  out = out.replace(EXTERNAL_CSS_URL, (whole, quote, url) => (/\.(?:woff2?|ttf|otf|eot)(?:[?#]|$)/i.test(url) ? whole : `url("${placeholderImage("Image")}")`));
  return out;
}

/** The sentence added to a saved reply when some photos were not found. */
export function missingPhotosNote(missing) {
  if (!missing?.length) return "";
  const list = missing.slice(0, 4).join(", ");
  return `No openly licensed photo was found for ${list}${missing.length > 4 ? " and others" : ""}, so a placeholder image is shown there instead. Ask again with a different description to try another photo.`;
}
