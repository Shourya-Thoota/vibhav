import { skillSettings } from "./actions.js";
import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { userSkills } from "../db/schema.js";
import { boundedResources, dependencyIds, normalizeTriggers, RESOURCE_EXTENSIONS } from "./format.js";

export function checkedResources(files) {
  const paths = new Set();
  if (!Array.isArray(files)) throw new Error("Expected a list of reference files.");
  for (const file of files) {
    const path = file?.path;
    if (typeof path !== "string" || path.length > 200 || path.split("/").length > 5 || /(?:^|\/)skill\.md$/i.test(path) || path.includes("..") || /%(?:2f|5c)/i.test(path) || /[\\:\x00-\x1f]/.test(path) ||
        path.split("/").some(part => !part.trim() || part === "." || part === "..") ||
        !RESOURCE_EXTENSIONS.has(path.slice(path.lastIndexOf(".")).toLowerCase()) ||
        paths.has(path.toLowerCase()) || typeof file.content !== "string") {
      throw new Error("Give each reference a unique text file path and text content.");
    }
    paths.add(path.toLowerCase());
  }
  const { resources, skipped } = boundedResources(files.map(({ path, content }) => ({ path, content })));
  if (skipped) throw new Error("Use up to 20 text files, 64 KB each and 256 KB total.");
  return resources;
}

const SOURCES = new Set(["manual", "upload", "github"]);
const cleanStyle = (value) => (typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim().slice(0, 200) : null);
// Where a skill came from is set only by the server (an upload or a GitHub install), never from a request body.
function sourceFields(source = {}) {
  if (!source || !SOURCES.has(source.source)) return {};
  return {
    source: source.source,
    sourceUrl: typeof source.sourceUrl === "string" ? source.sourceUrl.slice(0, 500) : null,
    sourcePath: typeof source.sourcePath === "string" ? source.sourcePath.slice(0, 500) : null,
    sourceRef: typeof source.sourceRef === "string" ? source.sourceRef.slice(0, 100) : null,
    sourceSha: typeof source.sourceSha === "string" ? source.sourceSha.slice(0, 64) : null,
    sourceCheckedAt: new Date(),
  };
}

let activeDb = db;
export function setSkillsDbForTest(client) {
  activeDb = client;
}

/**
 * Validates declarative skill instructions to ensure safe prompt-level directives
 * and prevent arbitrary script execution.
 */
export function validateSkillInstructions(instructions) {
  if (typeof instructions !== "string" || !instructions.trim()) {
    throw new Error("Skill instructions are required.");
  }
  if (instructions.length > 50000) {
    throw new Error("Skill instructions cannot exceed 50,000 characters.");
  }
  // Disallow executable script injections outside code blocks
  const strippedOfCode = instructions
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]+`/g, "");

  if (/<script\b[^>]*>[\s\S]*?<\/script>/i.test(strippedOfCode) || /<script\b/i.test(strippedOfCode) || /javascript:\s*[^;\s"']/i.test(strippedOfCode)) {
    throw new Error("Skills must contain declarative prompt instructions only. Script tags and executable code are prohibited.");
  }
  return instructions.trim();
}

/**
 * Lists all skills configured for an authenticated user.
 */
export async function listUserSkills(userId) {
  if (!userId) throw new Error("A user ID is required.");
  // Avoid loading up to five historical bundles per skill into every chat.
  const { revisions, ...current } = getTableColumns(userSkills);
  return activeDb
    .select(current)
    .from(userSkills)
    .where(eq(userSkills.userId, userId))
    .orderBy(userSkills.createdAt);
}

/**
 * Creates a new declarative reusable skill for an authenticated user.
 */
export async function createUserSkill(userId, {
  name,
  description = null,
  instructions,
  enabled = true,
  settings,
  requiredTools = [],
  requiredConnectors = [],
  triggers = [],
  version = null,
  imageStyle = null,
  resources = [],
}, { source = null } = {}) {
  if (!userId) throw new Error("A user ID is required.");
  if (typeof name !== "string" || !name.trim()) {
    throw new Error("Skill name is required.");
  }
  const cleanName = name.trim().slice(0, 80);
  const cleanInstructions = validateSkillInstructions(instructions);

  const [skill] = await activeDb
    .insert(userSkills)
    .values({
      userId,
      name: cleanName,
      description: typeof description === "string" ? description.trim().slice(0, 300) : null,
      instructions: cleanInstructions,
      enabled: Boolean(enabled),
      settings: skillSettings(settings),
      requiredTools: dependencyIds(requiredTools),
      requiredConnectors: dependencyIds(requiredConnectors),
      triggers: normalizeTriggers(triggers),
      version: typeof version === "string" && version.trim() ? version.trim().slice(0, 40) : null,
      imageStyle: cleanStyle(imageStyle),
      resources: checkedResources(resources),
      ...sourceFields(source),
    })
    .returning();

  return skill;
}

/**
 * Updates an existing skill owned by the user.
 */
export async function updateUserSkill(userId, skillId, updates = {}, { source = null } = {}) {
  if (!userId || !skillId) throw new Error("userId and skillId are required.");

  const payload = { updatedAt: new Date() };

  if (typeof updates.name === "string" && updates.name.trim()) {
    payload.name = updates.name.trim().slice(0, 80);
  }
  if (typeof updates.description !== "undefined") {
    payload.description = typeof updates.description === "string" ? updates.description.trim().slice(0, 300) : null;
  }
  if (typeof updates.instructions === "string") {
    payload.instructions = validateSkillInstructions(updates.instructions);
  }
  if (updates.settings !== undefined) {
    // Merge only explicit owner choices atomically. A change of action must not
    // re-enable automatic matching or references on a manual import.
    const patch = updates.settings;
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Invalid skill settings.");
    const normalized = skillSettings(patch);
    for (const key of Object.keys(normalized)) {
      if (!Object.hasOwn(patch, key)) delete normalized[key];
      else if (normalized[key] !== patch[key]) throw new Error("Invalid skill setting: " + key);
    }
    payload.settings = sql`${userSkills.settings} || ${JSON.stringify(normalized)}::jsonb`;
  }
  if (typeof updates.enabled === "boolean") {
    payload.enabled = updates.enabled;
  }
  if (Array.isArray(updates.requiredTools)) {
    payload.requiredTools = dependencyIds(updates.requiredTools);
  }
  if (Array.isArray(updates.requiredConnectors)) {
    payload.requiredConnectors = dependencyIds(updates.requiredConnectors);
  }
  if (Array.isArray(updates.triggers) || typeof updates.triggers === "string") {
    payload.triggers = normalizeTriggers(updates.triggers);
  }
  if (typeof updates.imageStyle !== "undefined") {
    payload.imageStyle = cleanStyle(updates.imageStyle);
  }
  if (updates.version !== undefined) payload.version = typeof updates.version === "string" && updates.version.trim() ? updates.version.trim().slice(0, 40) : null;
  if (updates.resources !== undefined) payload.resources = checkedResources(updates.resources);
  if (source) Object.assign(payload, sourceFields(source));

  // Capture the previous content atomically. Restores never change permissions or install provenance.
  if (["name", "description", "instructions", "triggers", "imageStyle", "resources", "version"].some(key => key in payload)) {
    payload.revisions = sql`(jsonb_build_array(jsonb_build_object(
      'name', ${userSkills.name}, 'description', ${userSkills.description},
      'instructions', ${userSkills.instructions}, 'triggers', ${userSkills.triggers},
      'imageStyle', ${userSkills.imageStyle}, 'resources', ${userSkills.resources},
      'version', ${userSkills.version}, 'updatedAt', ${userSkills.updatedAt}
    )) || ${userSkills.revisions}) - 5`;
  }

  const [updated] = await activeDb
    .update(userSkills)
    .set(payload)
    .where(and(eq(userSkills.id, skillId), eq(userSkills.userId, userId)))
    .returning();

  if (!updated) {
    throw new Error("Skill not found or unauthorized.");
  }
  return updated;
}

/**
 * Deletes a skill owned by the user.
 */
export async function deleteUserSkill(userId, skillId) {
  if (!userId || !skillId) throw new Error("userId and skillId are required.");

  const deleted = await activeDb
    .delete(userSkills)
    .where(and(eq(userSkills.id, skillId), eq(userSkills.userId, userId)))
    .returning({ id: userSkills.id });

  return deleted.length > 0;
}

/** Records that these skills were loaded for a reply (shown as "last used"). Best effort. */
export async function markSkillsUsed(userId, skillIds) {
  if (!userId || !skillIds?.length) return;
  await activeDb.update(userSkills).set({ lastUsedAt: new Date() }).where(and(eq(userSkills.userId, userId), inArray(userSkills.id, skillIds)));
}

/** One skill of this person's, or null. */
export async function getUserSkill(userId, skillId) {
  if (!userId || !skillId) return null;
  const [skill] = await activeDb.select().from(userSkills).where(and(eq(userSkills.id, skillId), eq(userSkills.userId, userId))).limit(1);
  return skill ?? null;
}

/** A skill already installed from this GitHub location, if any. */
export async function findGitHubSkill(userId, sourceUrl, sourcePath) {
  const [skill] = await activeDb.select().from(userSkills)
    .where(and(eq(userSkills.userId, userId), eq(userSkills.source, "github"), eq(userSkills.sourcePath, sourcePath), eq(userSkills.sourceUrl, sourceUrl))).limit(1);
  return skill ?? null;
}
