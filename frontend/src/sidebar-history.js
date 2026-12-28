// The sidebar history's organisation (Batch 3B #31): conversations grouped by when they were last active, a quick title filter, and which
// sections a person has folded away. Pure, so the grouping is tested without a browser (test/sidebar-history.test.js).

const DAY = 86_400_000;

function startOfDay(time) {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** The label for a conversation's last activity, relative to `now`. */
export function historyBucket(value, now = Date.now()) {
  const time = new Date(value ?? 0).getTime();
  if (!Number.isFinite(time) || time <= 0) return "Older";
  const today = startOfDay(now);
  if (time >= today) return "Today";
  if (time >= today - DAY) return "Yesterday";
  if (time >= today - 7 * DAY) return "Previous 7 days";
  if (time >= today - 30 * DAY) return "Previous 30 days";
  return "Older";
}

/** Groups conversations (already newest first) into labelled runs, keeping their order. */
export function groupHistory(conversations, now = Date.now()) {
  const groups = [];
  for (const conversation of conversations) {
    const label = historyBucket(conversation.updatedAt, now);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(conversation);
    else groups.push({ label, items: [conversation] });
  }
  return groups;
}

/** Case- and accent-insensitive title match; every word must appear. */
export function matchesHistoryFilter(conversation, query) {
  const fold = (text) => String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const title = fold(conversation.title || "Untitled chat");
  return words.every((word) => title.includes(word));
}

/** The filter field appears once a list is long enough to need it. */
export const HISTORY_FILTER_MIN = 6;

const SECTIONS_KEY = "vibhavgpt-sidebar-folded";
export function readFoldedSections() {
  try {
    const saved = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}
export function writeFoldedSections(ids) {
  try { localStorage.setItem(SECTIONS_KEY, JSON.stringify([...ids])); } catch { /* storage blocked */ }
}
