// What a successful connector read looks like to the model.
//
// Composio documents a tool's `data` output as a string, while some tools
// return an object. Either way the provider's own fields must reach the model
// readable, because that is where an answer such as a channel's title lives.
//   object data -> used as it is
//   string data that holds JSON -> parsed, so the model reads real JSON and not
//                                  a JSON document escaped inside a string
//   anything else -> left alone
// The result is capped so one large response cannot crowd out the conversation.

import { cleanConnectorText } from "./file-text.js";

export const CONNECTOR_RESULT_LIMIT = 12_000;

export function unwrapProviderData(payload) {
  if (payload && typeof payload === "object" && !Array.isArray(payload) && typeof payload.data === "string") {
    try {
      const parsed = JSON.parse(payload.data);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // Not JSON: the string is the data.
    }
  }
  return payload;
}

// A provider may return either JSON or JSON encoded inside a string. Apply
// the same credential filter before every path, including non-list results.
function publicResult(value, depth = 0) {
  if (depth > 14) return "[nested content omitted]";
  if (Array.isArray(value)) return value.map(v => publicResult(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => CURSORS.includes(key) || !SECRET_KEY.test(key))
      .map(([key, item]) => [key, publicResult(item, depth + 1)]));
  }
  if (typeof value !== "string") return value;
  if (/^\s*[\[{]/.test(value)) {
    try { return publicResult(JSON.parse(value), depth + 1); } catch { /* plain text */ }
  }
  return value.replace(/\b(?:bearer\s+[A-Za-z0-9._~+/-]+=*|(?:xox[baprs]-|ghp_|sk-)[\w-]{10,})/gi, "[redacted]")
    .replace(/([?&](?:access_token|refresh_token|api_key|signature|x-amz-signature|sig)=)[^&\s]+/gi, "$1[redacted]");
}

export function connectorResultContent(payload, serviceName, { toolName = null } = {}) {
  payload = publicResult(payload);
  // A list or search is reduced and bounded first (compactListResult); anything else, or a payload with no list in it, is cleaned text.
  if (toolName && isListTool(toolName)) {
    const compact = compactListResult(payload, serviceName);
    if (compact) return compact;
  }
  const data = unwrapProviderData(payload);
  const content = cleanConnectorText(data, CONNECTOR_RESULT_LIMIT);
  return content || `${serviceName} returned an empty result.`;
}

// ---- Compact list and search results (2026-11-26) -----------------------------------------------------------------------------------------
// A list or search from any connector comes back as an array of provider objects with dozens of fields each. Sent as it is, one result
// can take a whole tool message, and a few rounds exceed the turn's budget. For list and search tools the items are reduced to the fields
// an answer uses, each string shortened, at most LIST_ITEM_LIMIT items, and the result says how many were returned, how many are shown,
// and whether the provider has more (with its cursor, so the next page can be asked for explicitly). Never a silent cut.

export const LIST_ITEM_LIMIT = 40;
export const LIST_RESULT_CHAR_BUDGET = 8_000;
const FIELD_CHARS = 140;
const KEEP = [
  "id", "key", "number", "iid", "name", "full_name", "title", "subject", "summary", "snippet", "description", "state", "status",
  "from", "sender", "date", "created_at", "createdAt", "created", "updated_at", "updatedAt", "updated", "start", "end", "due",
  "url", "html_url", "web_url", "webUrl", "permalink", "link", "path", "path_display", "mimeType", "size", "channel", "user",
  "assignee", "fields", "properties", "rowCount", "values",
  // Provider-specific names and links (2026-11-26): Linear's issue key, Outlook's received time and message link, GitLab's project path.
  "identifier", "receivedDateTime", "webLink", "path_with_namespace",
];
const CURSORS = ["nextPageToken", "next_page_token", "next_cursor", "nextCursor", "cursor", "after", "endCursor", "next", "offset"];
const SECRET_KEY = /token|secret|password|authorization|cookie|signature|credential|api_?key/i;

/** Whether a tool is a list or search, by name: these are the results that are compacted. */
export const isListTool = (name) => /(?:^|_)(?:list|search|find|query)(?:_|$)|values_get/i.test(String(name ?? ""));

const short = (value) => {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > FIELD_CHARS ? `${value.slice(0, FIELD_CHARS - 1)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 6).map(short).filter((item) => item !== undefined);
  if (typeof value === "object") {
    // A nested object keeps only its naming fields (an assignee's name, a sender's address, a date's value), never anything secret.
    const named = {};
    for (const key of ["name", "login", "email", "emailAddress", "address", "displayName", "title", "dateTime", "date", "value"]) {
      if (key in value && !SECRET_KEY.test(key)) named[key] = short(value[key]);
    }
    return Object.keys(named).length ? named : undefined;
  }
  return undefined;
};

function compactItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return short(item);
  const out = {};
  for (const key of KEEP) {
    if (!(key in item) || SECRET_KEY.test(key)) continue;
    const value = short(item[key]);
    if (value !== undefined && value !== "") out[key] = value;
  }
  return Object.keys(out).length ? out : short(JSON.stringify(item));
}

/** The main array in a provider payload and the provider's paging hints, wherever the envelope put them. */
export function listInPayload(payload) {
  let best = null; let cursor = null; let total = null; let more = false;
  const visit = (value, depth) => {
    if (!value || typeof value !== "object" || depth > 5) return;
    if (Array.isArray(value)) {
      if (value.some((item) => item && typeof item === "object") && (!best || value.length > best.length)) best = value;
      return;
    }
    for (const key of CURSORS) if (cursor === null && typeof value[key] === "string" && value[key]) cursor = { key, value: value[key] };
    for (const key of ["total", "total_count", "totalCount", "resultSizeEstimate", "count"]) if (total === null && Number.isInteger(value[key])) total = value[key];
    if (value.has_more === true || value.hasMore === true || value.hasNextPage === true || value.incomplete_results === true) more = true;
    for (const child of Object.values(value)) visit(child, depth + 1);
  };
  visit(payload, 0);
  return { items: best, cursor, total, more: more || Boolean(cursor) };
}

/** A compact, bounded text for a list or search result; null when the payload holds no list (the caller then uses the plain text). */
export function compactListResult(payload, serviceName) {
  const data = unwrapProviderData(payload);
  const { items, cursor, total, more } = listInPayload(data);
  if (!items) return null;
  const lines = [];
  let used = 0;
  for (const item of items.slice(0, LIST_ITEM_LIMIT)) {
    const line = JSON.stringify(compactItem(item));
    if (used + line.length > LIST_RESULT_CHAR_BUDGET) break;
    lines.push(line);
    used += line.length + 1;
  }
  const shown = lines.length;
  const head = [
    `${serviceName} returned ${items.length} item${items.length === 1 ? "" : "s"}${Number.isInteger(total) && total > items.length ? ` of about ${total}` : ""}; ${shown === items.length ? "all are shown" : `${shown} are shown, reduced to their main fields`}.`,
    more || (Number.isInteger(total) && total > items.length)
      ? `There are more results${cursor ? ` (next page: pass ${cursor.key} "${short(cursor.value)}")` : ""}. Do not say this is everything.`
      : "This is the complete result for the request.",
  ];
  return `${head.join(" ")}\n${lines.join("\n")}`;
}
