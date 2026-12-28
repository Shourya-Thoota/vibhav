import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage();
// Without search-result storage rights, a web-searched answer is not stored. A model reading the conversation later sees this line in its
// place (the person's own question is saved as written).
export const TRANSIENT_HISTORY = "[This answer used live web search results, which are not kept. If the next message depends on it, search again.]";
export const withChatPersistence = (fn) => scope.run({ transient: false }, fn);
export const isTransientSearch = () => scope.getStore()?.transient === true;
export function markTransientSearch() {
  const state = scope.getStore();
  if (!state) throw new Error("Transient search requires a request scope.");
  state.transient = true;
}
export function rejectTransientPersistence() {
  if (isTransientSearch()) throw Object.assign(new Error("Temporary web-search content cannot be saved or used in files or actions."), { status: 422, code: "research_storage_unavailable" });
}
