// The hash that binds an approval card to exactly what will run (2026-11-28).
//
// The earlier hash passed the payload's top-level keys to JSON.stringify as its replacer, and a replacer array filters keys at every depth: a
// nested value (a calendar invite's attendees, a row's cells, a page's properties) was dropped before hashing, so two payloads that differed only
// there had the same hash. This serializes the whole payload, at every depth, with object keys sorted, so the same payload always hashes the
// same (whatever order its keys come back from the database in) and any change anywhere in it changes the hash.
import { createHash } from "node:crypto";

/** The payload as JSON with every object's keys sorted, at every depth. Values JSON cannot hold are dropped or become null, as JSON.stringify does. */
export function stableStringify(value) {
  return JSON.stringify(canonical(value ?? {})) ?? "null";
}

function canonical(value) {
  if (value === null || typeof value !== "object") return typeof value === "number" && !Number.isFinite(value) ? null : value;
  if (typeof value.toJSON === "function") return canonical(value.toJSON());
  if (Array.isArray(value)) return value.map((item) => {
    const out = canonical(item);
    return out === undefined || typeof out === "function" || typeof out === "symbol" ? null : out;
  });
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const item = canonical(value[key]);
    if (item !== undefined && typeof item !== "function" && typeof item !== "symbol") out[key] = item;
  }
  return out;
}

/** SHA-256 of the stable serialization, as hex. */
export function computePayloadHash(payload) {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}
