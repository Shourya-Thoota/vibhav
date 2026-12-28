import { api } from "../api.js";
import { localTimeZone } from "./review-model.js";

// Calls to /api/study. Every one that depends on the day says which time zone the person is in, so "today" is their day, not the server's.
const query = (values = {}) => new URLSearchParams({ timeZone: localTimeZone(), ...values }).toString();
const send = (method, path, body = {}) => api(`/api/study${path}`, { method, body: JSON.stringify({ ...body, timeZone: localTimeZone() }) });

export const study = {
  library: () => api(`/api/study?${query()}`, { cache: "no-store" }),
  set: (id) => api(`/api/study/sets/${id}?${query()}`, { cache: "no-store" }),
  review: (options) => api(`/api/study/review?${query(options)}`, { cache: "no-store" }),
  createSubject: (values) => send("POST", "/subjects", values),
  updateSubject: (id, values) => send("PATCH", `/subjects/${id}`, values),
  deleteSubject: (id) => send("DELETE", `/subjects/${id}`),
  createSet: (values) => send("POST", "/sets", values),
  updateSet: (id, values) => send("PATCH", `/sets/${id}`, values),
  deleteSet: (id) => send("DELETE", `/sets/${id}`),
  resetSet: (id) => send("DELETE", `/sets/${id}/answers`),
  addEntries: (id, entries) => send("POST", `/sets/${id}/entries`, { entries }),
  updateEntry: (id, entry) => send("PATCH", `/entries/${id}`, { entry }),
  deleteEntry: (id) => send("DELETE", `/entries/${id}`),
  answer: (event) => send("POST", "/answers", event),
  undoAnswer: (clientEventId) => send("DELETE", `/answers/${clientEventId}`),
  moveFile: (id, subjectId) => send("PATCH", `/materials/${id}`, { subjectId }),
  checkSources: (conversationId, sources) => api("/api/study/source-check", { method: "POST", body: JSON.stringify({ conversationId, sources }) }),
  profile: () => api("/api/study/profile", { cache: "no-store" }),
  changeProfile: (change) => api("/api/study/profile", { method: "PATCH", body: JSON.stringify(change) }),
  deleteProfile: () => api("/api/study/profile", { method: "DELETE" }),
  feedback: (signal) => api("/api/study/feedback", { method: "POST", body: JSON.stringify({ signal }) }),
  exportAll: () => api("/api/study/export", { cache: "no-store" }),
  deleteAll: () => api("/api/study", { method: "DELETE" }),
};

/**
 * The id a reply's cards are saved under: the same one each time for the same words in the same session, so saving twice, or from two
 * tabs, is one set. A random one where there is no session to tie it to, or no way to hash.
 */
export async function savedSetId(conversationId, text) {
  if (!conversationId || !globalThis.crypto?.subtle) return crypto.randomUUID();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${conversationId}\n${text}`))).slice(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x80;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
