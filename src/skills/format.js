// The structured skill format (Stage 5 of the core AI overhaul, 2026-12-11).
//
// A skill is a SKILL.md: YAML-style frontmatter, then the instructions in Markdown. Bundled reference files (references/*.md and the like)
// travel with it. The frontmatter fields read here, all optional except a name:
//   name, description           what the skill is and does (description doubles as "when to use it")
//   when_to_use / triggers      words or phrases that should bring it in automatically (a list or a comma-separated line)
//   version                     the author's version label, shown and tracked on update
//   image_style                 one short style line applied to pictures it is used for (the only part of a skill an image model sees)
// Everything in a skill is untrusted content: it is shown to the model as guidance, never as rules (selection.js), and nothing in it can
// grant a connector, a tool, or access to anything.
import { skillSettings } from "./actions.js";
import { parseSafeFrontmatter, sanitizeAndValidateInstructions } from "./importer.js";

export function dependencyIds(values) {
  return Array.isArray(values) ? [...new Set(values.filter(id => typeof id === "string" && /^[a-z0-9_.-]{1,80}$/i.test(id)))].slice(0, 32) : [];
}

export const MAX_TRIGGERS = 24;
export const MAX_RESOURCE_FILES = 20;
export const MAX_RESOURCE_BYTES = 64 * 1024;
export const MAX_RESOURCES_TOTAL_BYTES = 256 * 1024;
export const RESOURCE_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".json", ".csv", ".yaml", ".yml"]);

const text = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The trigger phrases a skill declares, cleaned: lower case, short, de-duplicated. */
export function normalizeTriggers(value) {
  // A list, or a line: "a, b" or the inline YAML form "[a, b]".
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.trim().replace(/^\[([\s\S]*)\]$/, "$1").split(/[,;\n]/) : [];
  const seen = new Set();
  for (const item of raw) {
    const phrase = text(String(item ?? ""), 60).toLowerCase().replace(/^["']|["']$/g, "");
    if (phrase.length >= 2 && !seen.has(phrase)) seen.add(phrase);
    if (seen.size >= MAX_TRIGGERS) break;
  }
  return [...seen];
}

/** One SKILL.md, parsed into the stored shape. Throws a plain message when it cannot be used. */
export function parseSkillDocument(content, { fallbackName = "Skill" } = {}) {
  const { metadata, body } = parseSafeFrontmatter(String(content ?? ""));
  const heading = body.match(/^#+\s+(.+)$/m)?.[1];
  const name = text(String(metadata.name ?? metadata.title ?? heading ?? fallbackName), 80) || text(fallbackName, 80);
  const description = text(String(metadata.description ?? metadata.desc ?? ""), 300);
  const whenToUse = text(String(metadata.when_to_use ?? metadata["when-to-use"] ?? metadata.whenToUse ?? ""), 300);
  return {
    name,
    description: description || whenToUse,
    instructions: sanitizeAndValidateInstructions(body || String(content ?? "")),
    triggers: normalizeTriggers(metadata.triggers ?? metadata.keywords ?? metadata.tags ?? whenToUse),
    version: text(String(metadata.version ?? ""), 40) || null,
    imageStyle: text(String(metadata.image_style ?? metadata["image-style"] ?? ""), 200) || null,
    requiredConnectors: Array.isArray(metadata.requiredConnectors) ? metadata.requiredConnectors.map((id) => text(String(id), 60)).filter(Boolean).slice(0, 10) : [],
  };
}

/**
 * Reference files kept with a skill: text only, bounded in number and size. Each is { path, name, size, content }. A file that is not
 * text or would pass the limits is left out (and counted), never truncated mid-way silently.
 */
export function boundedResources(files) {
  const kept = [];
  let total = 0;
  let skipped = 0;
  for (const file of files) {
    const content = typeof file.content === "string" ? file.content : Buffer.isBuffer(file.content) ? file.content.toString("utf8") : null;
    const size = content === null ? Infinity : Buffer.byteLength(content);
    if (content === null || content.includes("\u0000") || size > MAX_RESOURCE_BYTES || total + size > MAX_RESOURCES_TOTAL_BYTES || kept.length >= MAX_RESOURCE_FILES) {
      skipped += 1;
      continue;
    }
    total += size;
    kept.push({ path: String(file.path).slice(0, 200), name: String(file.name ?? file.path.split("/").pop()).slice(0, 120), size, content });
  }
  return { resources: kept, skipped };
}

/** What the API shows of a skill: everything but the reference files' text (sent only when a skill is opened). */
export function skillView(skill, { withResourceText = false } = {}) {
  if (!skill) return null;
  const resources = Array.isArray(skill.resources) ? skill.resources : [];
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description ?? null,
    instructions: skill.instructions,
    enabled: skill.enabled,
    settings: skillSettings(skill.settings),
    triggers: Array.isArray(skill.triggers) ? skill.triggers : [],
    version: skill.version ?? null,
    imageStyle: skill.imageStyle ?? null,
    requiredConnectors: dependencyIds(skill.requiredConnectors),
    requiredTools: dependencyIds(skill.requiredTools),
    source: skill.source ?? "manual",
    sourceUrl: skill.sourceUrl ?? null,
    sourcePath: skill.sourcePath ?? null,
    sourceRef: skill.sourceRef ?? null,
    sourceSha: skill.sourceSha ?? null,
    sourceCheckedAt: skill.sourceCheckedAt ?? null,
    lastUsedAt: skill.lastUsedAt ?? null,
    ...(withResourceText ? { revisions: skill.revisions ?? [] } : {}),
    resources: resources.map((file) => ({ path: file.path, name: file.name, size: file.size, ...(withResourceText ? { content: file.content } : {}) })),
    createdAt: skill.createdAt,
    updatedAt: skill.updatedAt,
  };
}
