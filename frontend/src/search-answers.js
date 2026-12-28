// Web-searched answers the server does not store (no search-result storage rights: src/chat/transient-context.js). The page that asked
// keeps them, with the sources they cite, by message id and conversation, so switching chats, reloading history or reloading the page in this tab still shows them,
// and a follow-up can send them back for context. Kept in this tab's sessionStorage, so they go when the tab is closed; never in
// localStorage and never on the server.
//
// The copy belongs to one signed-in account: a different account (or signing out) clears it, so no one sees another's answers in a
// shared tab. If storage is unavailable or full, the in-memory copy still serves this page; nothing here ever throws.

export const SEARCH_ANSWERS_KEY = "vibhavgpt-search-answers";
export const SEARCH_ANSWERS_LIMIT = 50;

export const SEARCH_SOURCES_LIMIT = 20;

const memory = new Map(); // messageId -> { conversationId, text, sources }, oldest first
let owner = null;
let session = Symbol();

// The fields the page shows for a source (citations.js), bounded; a source without a web link or a number is dropped.
const short = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
function cleanSources(list) {
  if (!Array.isArray(list)) return [];
  const kept = [];
  const seen = new Set();
  for (const source of list) {
    let parsed;
    try {
      parsed = new URL(String(source?.url ?? ""));
      if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.href.length > 2000) continue;
    } catch { continue; }
    if (seen.has(source?.n) || !Number.isInteger(source?.n) || source.n < 1 || source.n > 999) continue;
    seen.add(source.n);
    kept.push({
      n: source.n, url: parsed.href, title: short(source.title, 300), domain: parsed.hostname.replace(/^www\./, ""),
      publishedDate: short(source.publishedDate, 40) || null,
      ...(typeof source.cited === "boolean" ? { cited: source.cited } : {}),
    });
  }
  if (kept.length <= SEARCH_SOURCES_LIMIT) return kept;
  // A reference cited late in a research turn still needs its original number.
  return kept.sort((a, b) => Number(b.cited === true) - Number(a.cited === true))
    .slice(0, SEARCH_SOURCES_LIMIT).sort((a, b) => a.n - b.n);
}

function storage() {
  try { return globalThis.sessionStorage ?? null; } catch { return null; }
}

function persist() {
  const store = storage();
  if (!store) return;
  try {
    // Under storage pressure keep a suffix of complete answers, never a partial
    // answer or a set of sources detached from the text. Keep all 50 in memory.
    const entries = [...memory];
    while (owner) {
      try {
        store.setItem(SEARCH_ANSWERS_KEY, JSON.stringify({ v: 1, owner, entries }));
        return;
      } catch (error) {
        if (error?.name !== "QuotaExceededError" || entries.length <= 1) break;
        entries.splice(0, Math.ceil(entries.length / 2));
      }
    }
    // A failed overwrite must not resurrect the previous snapshot on reload.
    store.removeItem(SEARCH_ANSWERS_KEY);
  } catch { /* storage is blocked: the in-memory copy stays */ }
}

function hydrate() {
  try {
    const raw = storage()?.getItem(SEARCH_ANSWERS_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!data || typeof data.owner !== "string" || !data.owner || !Array.isArray(data.entries)) return;
    owner = data.owner;
    for (const entry of data.entries.slice(-SEARCH_ANSWERS_LIMIT)) {
      const [messageId, value] = Array.isArray(entry) ? entry : [];
      if (typeof messageId === "string" && messageId && typeof value?.conversationId === "string" && value.conversationId && typeof value.text === "string") {
        memory.set(messageId, { conversationId: value.conversationId, text: value.text, sources: cleanSources(value.sources) });
      }
    }
  } catch { /* unreadable: start empty */ }
}

// Once, when the module loads: before any render.
hydrate();

/** The signed-in account (or null when signed out). A change of account, or signing out, clears every kept answer. */
export function claimSearchAnswers(userId) {
  const next = typeof userId === "string" && userId ? userId : null;
  if (next === owner) return;
  session = Symbol();
  memory.clear();
  owner = next;
  persist();
}

/** Forget every kept answer (sign-out, account deletion). */
export function clearSearchAnswers() {
  session = Symbol();
  memory.clear();
  owner = null;
  persist();
}

// Capture this before starting a stream. Navigating away from Chat is fine,
// but even a sign-out followed by a login to the same account ends this session.
export function searchAnswerWriter() {
  const started = session;
  return reply => {
    if (started === session) rememberSearchAnswer(reply);
  };
}

/** Keep a reply's answer if it is an unstored web-searched one. Only for the signed-in account; the newest 50 are kept. */
export function rememberSearchAnswer(reply) {
  if (!owner || !reply?.transientSearch || typeof reply.reply !== "string") return;
  const { messageId, conversationId } = reply;
  if (typeof messageId !== "string" || !messageId || typeof conversationId !== "string" || !conversationId) return;
  memory.delete(messageId);
  memory.set(messageId, { conversationId, text: reply.reply, sources: cleanSources(reply.sources) });
  while (memory.size > SEARCH_ANSWERS_LIMIT) memory.delete(memory.keys().next().value);
  persist();
}

/** The kept answer for this message in this conversation, or "" (never one kept under another conversation). */
export function searchAnswer(messageId, conversationId) {
  const entry = memory.get(messageId);
  return entry && conversationId && entry.conversationId === conversationId ? entry.text : "";
}

/** The sources kept with that answer (numbered as its [n] marks), or [] (never ones kept under another conversation). */
export function searchSources(messageId, conversationId) {
  const entry = memory.get(messageId);
  return entry && conversationId && entry.conversationId === conversationId ? entry.sources.map((source) => ({ ...source })) : [];
}
