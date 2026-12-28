// Server-side fetch of a file URL returned by a connector. HTTPS only, public
// addresses only, no credentials forwarded, and a hard size cap. The connection
// uses the addresses checked here, so a name cannot resolve to a public address
// for the check and a private one for the request.
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const unsafe = (message) => Object.assign(new Error(message), { code: "unsafe_download" });

function ipv4Parts(address) {
  const ip = String(address || "").toLowerCase();
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  const parts = v4.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return parts;
}

function blockedIPv4(parts) {
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

// 6to4 (2002::/16) and the well-known NAT64 prefix (64:ff9b::/96) carry an IPv4 address.
function embeddedIPv4(ip) {
  const lower = ip.toLowerCase();
  if (lower.startsWith("2002:")) {
    const groups = lower.split(":");
    const pad = (group) => (group ?? "").padStart(4, "0");
    const hex = `${pad(groups[1])}${pad(groups[2])}`;
    if (/^[0-9a-f]{8}$/.test(hex)) {
      return [0, 2, 4, 6].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
    }
  }
  if (lower.startsWith("64:ff9b::")) {
    const rest = lower.slice("64:ff9b::".length);
    const dotted = ipv4Parts(rest);
    if (dotted) return dotted;
    const halves = rest.split(":");
    if (halves.length === 2 && /^[0-9a-f]{1,4}$/.test(halves[0]) && /^[0-9a-f]{1,4}$/.test(halves[1])) {
      const value = (Number.parseInt(halves[0], 16) << 16) + Number.parseInt(halves[1], 16);
      return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
    }
  }
  return null;
}

export function blockedAddress(address) {
  const ip = String(address || "").toLowerCase();
  if (!isIP(ip)) return true;
  if (ip === "::" || ip === "::1" || ip === "0.0.0.0") return true;
  if (ip.startsWith("fe") || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("ff")) return true;
  const embedded = embeddedIPv4(ip);
  if (embedded && blockedIPv4(embedded)) return true;
  const parts = ipv4Parts(ip);
  if (!parts) return false;
  return blockedIPv4(parts);
}

// A lookup that answers only with the addresses already accepted. A later
// resolution of the same name cannot point the connection somewhere else.
export function pinnedLookup(addresses) {
  const pinned = (addresses ?? []).map((item) => ({
    address: item.address,
    family: item.family || (String(item.address).includes(":") ? 6 : 4),
  }));
  return function lookup(_hostname, options, callback) {
    const opts = typeof options === "function" ? {} : options ?? {};
    const done = typeof options === "function" ? options : callback;
    if (!pinned.length) {
      done(Object.assign(new Error("no address"), { code: "ENOTFOUND" }));
      return;
    }
    if (opts.all) done(null, pinned.map((item) => ({ address: item.address, family: item.family })));
    else done(null, pinned[0].address, pinned[0].family);
  };
}

function blockedHost(host) {
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "metadata.google.internal" || host === "metadata.google.com" || host === "metadata.goog") return true;
  if (/^\d+$/.test(host)) return true;
  if (/^\d+(\.\d+){3}$/.test(host) && !isIP(host)) return true;
  return false;
}

async function resolvePublicHttps(value, lookupImpl) {
  let url;
  try { url = new URL(String(value)); } catch { throw unsafe("That download link is not a usable HTTPS URL."); }
  if (url.protocol !== "https:" || url.username || url.password) throw unsafe("That download link is not a usable HTTPS URL.");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (blockedHost(host)) throw unsafe("That download link points at a blocked address.");
  let addresses;
  try {
    addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookupImpl(host, { all: true });
  } catch {
    throw unsafe("That download link points at a blocked address.");
  }
  if (!addresses?.length || addresses.some((item) => blockedAddress(item.address))) {
    throw unsafe("That download link points at a blocked address.");
  }
  return { url, addresses };
}

export async function assertPublicHttps(value, lookupImpl = lookup) {
  return (await resolvePublicHttps(value, lookupImpl)).url;
}

function headerMap(headers) {
  const mapped = new Map();
  for (const [key, value] of Object.entries(headers ?? {})) {
    mapped.set(key.toLowerCase(), Array.isArray(value) ? value.join(", ") : value ?? "");
  }
  return { get: (name) => mapped.get(String(name).toLowerCase()) ?? null };
}

// Node's fetch resolves the name again. This request connects only to the addresses already accepted.
function pinnedHttpsGet(url, lookupFn) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method: "GET", lookup: lookupFn, timeout: 20_000 }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        const body = Buffer.concat(chunks);
        resolve({ status, ok: status >= 200 && status < 300, headers: headerMap(res.headers), arrayBuffer: async () => body });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(Object.assign(new Error("The file download timed out."), { code: "download_failed" })));
    req.end();
  });
}

export async function fetchSafeHttps(value, fetchImpl = fetch, redirects = 0, lookupImpl = lookup) {
  if (redirects > MAX_REDIRECTS) throw unsafe("That download redirected too many times.");
  const { url, addresses } = await resolvePublicHttps(value, lookupImpl);
  const lookupFn = pinnedLookup(addresses);
  const response = fetchImpl === fetch
    ? await pinnedHttpsGet(url, lookupFn)
    : await fetchImpl(url, { method: "GET", redirect: "manual", lookup: lookupFn, signal: AbortSignal.timeout(20_000) });
  if (response.status >= 300 && response.status < 400) {
    const next = response.headers.get("location");
    if (!next) throw unsafe("That download redirect had no destination.");
    return fetchSafeHttps(new URL(next, url).toString(), fetchImpl, redirects + 1, lookupImpl);
  }
  if (!response.ok) throw Object.assign(new Error(`The file download failed (${response.status}).`), { code: "download_failed", httpStatus: response.status });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw Object.assign(new Error("That file is larger than 20 MB, so it was not read."), { code: "file_too_large" });
  return bytes;
}

const DOWNLOAD_KEYS = ["download_url", "downloadUrl", "s3url", "s3Url", "signed_url", "signedUrl", "file_url", "fileUrl"];

export function downloadUrlFromPayload(payload) {
  const objects = [];
  if (payload && typeof payload === "object") {
    objects.push(payload);
    if (payload.data && typeof payload.data === "object") objects.push(payload.data);
    if (payload.file && typeof payload.file === "object") objects.push(payload.file);
  }
  for (const source of objects) {
    for (const key of DOWNLOAD_KEYS) {
      const value = source[key];
      if (typeof value === "string" && value.startsWith("https://")) return value;
    }
  }
  return null;
}
