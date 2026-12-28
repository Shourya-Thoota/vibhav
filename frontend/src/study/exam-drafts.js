// A draft belongs to one signed-in account in one tab, including all parts of a set.
const PREFIX = "vibhavgpt:study-exam:";
const OWNER = "vibhavgpt:study-exam-owner";
let currentOwner;

export function clearExamDrafts(setId = null, entryId = null) {
  try {
    const part = PREFIX + setId;
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(PREFIX) || (setId && key !== part && !key.startsWith(part + ":"))) continue;
      if (entryId) {
        try {
          const ids = JSON.parse(sessionStorage.getItem(key))?.entryIds;
          if (Array.isArray(ids) && !ids.includes(entryId)) continue;
        } catch { /* Drop an unreadable draft. */ }
      }
      sessionStorage.removeItem(key);
    }
  } catch { /* Storage may be blocked. */ }
}

export function claimExamDrafts(userId) {
  if (currentOwner === userId) return;
  currentOwner = userId;
  try {
    const previous = sessionStorage.getItem(OWNER);
    if (!userId || (previous && previous !== userId)) clearExamDrafts();
    if (userId) sessionStorage.setItem(OWNER, userId);
    else sessionStorage.removeItem(OWNER);
  } catch { /* The exam can run without storage. */ }
}

export function loadExamDraft(key, entries) {
  if (!key || !currentOwner) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    // Older drafts had no owner. Restore only with the exact ordered IDs
    // returned by this account's set, then the next save stamps the owner.
    if (!saved || (saved.owner !== undefined && saved.owner !== currentOwner) || saved.count !== entries.length ||
        !Array.isArray(saved.entryIds) || saved.entryIds.length !== entries.length ||
        entries.some((entry, index) => !entry.id || entry.id !== saved.entryIds[index])) return null;
    if (!Number.isInteger(saved.position) || !entries[saved.position] ||
        !Number.isFinite(saved.startedAt) || saved.startedAt <= 0 ||
        !(saved.limit === null || (Number.isInteger(saved.limit) && saved.limit > 0)) ||
        !saved.answers || typeof saved.answers !== "object" || Array.isArray(saved.answers)) return null;
    for (const [index, value] of Object.entries(saved.answers)) {
      const item = entries[index];
      if (!/^\d+$/.test(index) || !item) return null;
      if (item.kind === "choice") {
        if (!Number.isInteger(value) || value < 0 || value >= item.options.length) return null;
      } else if (typeof value !== "string" || value.length > 2000) return null;
    }
    return saved;
  } catch { return null; }
}

export function storeExamDraft(key, draft) {
  if (!key) return true;
  try {
    if (!currentOwner) return false;
    if (draft) sessionStorage.setItem(key, JSON.stringify({ ...draft, owner: currentOwner }));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    try { sessionStorage.removeItem(key); } catch { /* Storage is blocked. */ }
    return false;
  }
}
