// Older activity says "Used". Both formats establish only that the skill was loaded.
const STEP = /^(?:Loaded|Used) the (.+) skill$/;

const SKIPPED_REASON = {
  not_applicable: "not applicable to this request",
  disabled: "turned off",
  too_large: "too long to include",
  not_found: "no longer exists",
};

/** { used: [{ name, how }], skipped: [{ name, reason }] } for one reply, or null when no skill was involved. */
export function skillsUsedView({ steps = [], skills = null } = {}) {
  const used = Array.isArray(skills?.used)
    ? skills.used.map((entry) => ({ name: String(entry.name ?? ""), how: entry.invoked === "selected" ? "picked" : "matched" })).filter((entry) => entry.name)
    : (Array.isArray(steps) ? steps : []).map((step) => STEP.exec(String(step ?? ""))?.[1]).filter(Boolean).map((name) => ({ name, how: null }));
  const skipped = (Array.isArray(skills?.skipped) ? skills.skipped : [])
    .filter((entry) => entry?.name)
    .map((entry) => ({ name: String(entry.name), reason: SKIPPED_REASON[entry.reason] ?? "not available" }));
  if (skills?.unavailable) skipped.push({ name:"Selected skill", reason:"unavailable" });
  return used.length || skipped.length ? { used, skipped } : null;
}
