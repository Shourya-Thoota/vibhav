import { outline, sources, duplicates, table } from "./text-workflows.js";
// Account preferences are never read from an import, model output or revision.
// Only these local functions receive the current message. No scripts or I/O.
const actions = {
  outline, sources, duplicates, table,
  metrics(text) {
    const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || [];
    return { words: words.length, characters: Array.from(text).length, nonemptyLines: text.split(/\r?\n/).filter(line => line.trim()).length };
  },
  checklist(text) {
    const items = text.split(/\r?\n/).flatMap(line => {
      const match = /^\s*(?:[-*+]\s+)?(?:\[([ xX])\]|TODO:|Action:)\s*(.+)$/i.exec(line);
      return match ? [{ done: !!match[1]?.trim(), text: match[2].trim().slice(0, 180) }] : [];
    });
    return { total: items.length, open: items.filter(item => !item.done).length, items: items.slice(0, 12) };
  },
};

export function skillSettings(value) {
  return {
    automatic: value?.automatic !== false,
    references: value?.references !== false,
    action: typeof value?.action === "string" && Object.hasOwn(actions, value.action) ? value.action : "none",
    research: value?.research === true,
  };
}

export function runSkillAction(skill, message) {
  if (!skill?.enabled) return null;
  const { action } = skillSettings(skill.settings);
  if (action === "none") return null;
  const input = String(message ?? "");
  return { action, result: actions[action](input.slice(0, 50000)), truncated: input.length > 50000 };
}
