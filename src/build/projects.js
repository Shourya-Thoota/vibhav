// Build's projects (owner request, 2026-11-15): one project per Build conversation, saved as numbered versions of validated files
// (src/build/artifacts.js). Every read and write names the signed-in person; another person's project is never found. Files are data:
// they are listed, shown as text, downloaded and zipped, never executed. Versions count towards the person's file storage.
import JSZip from "jszip";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { attachments, buildProjects, buildRevisions, conversations, messages } from "../db/schema.js";
import { ARTIFACT_LIMITS, generatedStlPath, isModelSpecPath, safeProjectPath } from "./artifacts.js";

/** The STL files the server generated from a model.json in this set (src/build/artifacts.js): derived, never edited by hand. */
export function generatedModelPaths(files = []) {
  return new Set(files.filter((file) => isModelSpecPath(file.path)).map((file) => file.path.replace(/(?:\.model)?\.json$/i, ".stl").toLowerCase()));
}

let activeDb = db;
export function setBuildDbForTest(client) { activeDb = client; }

export class BuildProjectError extends Error {
  constructor(message, status = 400, code = "build_project") { super(message); this.status = status; this.code = code; }
}

const MAX_BRIEF = 4000;

/** Bytes a person's Build versions take, for the storage allowance (uploads add theirs; see src/uploads/service.js). */
export async function buildStoredBytes(userId, executor = activeDb) {
  const [row] = await executor.select({ total: sql`coalesce(sum(${buildRevisions.totalBytes}), 0)::bigint` }).from(buildRevisions).where(eq(buildRevisions.userId, userId));
  return Number(row?.total ?? 0);
}

async function uploadedBytes(userId, executor) {
  const [row] = await executor.select({ total: sql`coalesce(sum(${attachments.sizeBytes}), 0)::bigint` }).from(attachments).where(eq(attachments.userId, userId));
  return Number(row?.total ?? 0);
}

/**
 * Saves a validated set of files as the conversation's next version. The conversation must be the person's own Build conversation, and
 * the version must fit their storage allowance (accountBytes); otherwise nothing is stored. Keeps the newest ARTIFACT_LIMITS.keepRevisions.
 *
 * `baseRevision` (2026-11-23) is the version the edit was written from (0 for a new project). The conversation row is locked for the
 * transaction, so two saves for one conversation happen one after the other; if a newer version was saved meanwhile (another tab, a
 * retry), this one is refused rather than replacing work its author never saw. Omitted, the save goes on top (restores use this).
 */
export async function saveRevision({ userId, conversationId, messageId = null, kind, entry, files, totalBytes, brief = "", title = "Build", accountBytes, baseRevision, replyFor = null }) {
  return activeDb.transaction(async (tx) => {
    const [conversation] = await tx.select({ id: conversations.id, mode: conversations.mode, title: conversations.title })
      .from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId))).limit(1).for("update");
    if (!conversation || conversation.mode !== "build") throw new BuildProjectError("That build was not found.", 404, "build_not_found");
    if (Number.isFinite(accountBytes)) {
      const used = (await uploadedBytes(userId, tx)) + (await buildStoredBytes(userId, tx));
      if (used + totalBytes > accountBytes) {
        throw new BuildProjectError("Your file storage is full, so this version of the project was not saved. Delete older files, chats or builds, then ask again.", 413, "storage-limit");
      }
    }
    let [project] = await tx.select().from(buildProjects).where(and(eq(buildProjects.conversationId, conversationId), eq(buildProjects.userId, userId))).limit(1);
    if (Number.isInteger(baseRevision) && (project?.currentRevision ?? 0) !== baseRevision) {
      throw Object.assign(new BuildProjectError(`The project changed while this was being written (it is now at version ${project?.currentRevision ?? 0}), so this edit was not saved over it.`, 409, "build_stale"), { currentRevision: project?.currentRevision ?? 0 });
    }
    if (!project) {
      [project] = await tx.insert(buildProjects).values({ userId, conversationId, title: String(conversation.title || title).slice(0, 120), kind, brief: String(brief).slice(0, MAX_BRIEF) }).returning();
    }
    const number = project.currentRevision + 1;
    await tx.insert(buildRevisions).values({ projectId: project.id, userId, number, kind, entry, files, totalBytes, messageId });
    await tx.update(buildProjects).set({ currentRevision: number, kind, updatedAt: new Date() }).where(eq(buildProjects.id, project.id));
    // The turn's final reply, written with the version: either both are stored or neither is (2026-11-23). A reply that cannot be written
    // rolls the version back, so a reload never shows a saved version under a "saving" reply, or a "saved" reply with no version.
    if (messageId && typeof replyFor === "function") {
      const written = await tx.update(messages).set({ content: replyFor(number) })
        .where(and(eq(messages.id, messageId), eq(messages.conversationId, conversationId))).returning({ id: messages.id });
      if (!written.length) throw new Error("The reply for this version could not be written.");
    }
    // Older versions past the limit are removed (their storage is freed); the newest are kept for rollback.
    const old = await tx.select({ id: buildRevisions.id }).from(buildRevisions).where(eq(buildRevisions.projectId, project.id))
      .orderBy(desc(buildRevisions.number)).offset(ARTIFACT_LIMITS.keepRevisions);
    if (old.length) await tx.delete(buildRevisions).where(inArray(buildRevisions.id, old.map((row) => row.id)));
    return { projectId: project.id, revision: number };
  });
}

const manifest = (revision) => ({
  revision: revision.number,
  kind: revision.kind,
  entry: revision.entry,
  totalBytes: revision.totalBytes,
  restoredFrom: revision.restoredFrom ?? null,
  createdAt: revision.createdAt,
  files: (revision.files ?? []).map((file) => ({ path: file.path, bytes: file.bytes, type: file.type })),
});

async function ownedProject(userId, projectId) {
  if (typeof projectId !== "string" || !/^[0-9a-f-]{36}$/i.test(projectId)) return null;
  const [project] = await activeDb.select().from(buildProjects).where(and(eq(buildProjects.id, projectId), eq(buildProjects.userId, userId))).limit(1);
  return project ?? null;
}

async function ownedRevision(userId, projectId, number) {
  const project = await ownedProject(userId, projectId);
  if (!project) return null;
  const wanted = number === "current" ? project.currentRevision : Number(number);
  if (!Number.isSafeInteger(wanted) || wanted < 1) return null;
  const [revision] = await activeDb.select().from(buildRevisions)
    .where(and(eq(buildRevisions.projectId, project.id), eq(buildRevisions.userId, userId), eq(buildRevisions.number, wanted))).limit(1);
  return revision ? { project, revision } : null;
}

/** The person's project for a conversation: its versions and the current version's file list (no contents), or null. */
export async function projectForConversation(userId, conversationId) {
  const [project] = await activeDb.select().from(buildProjects).where(and(eq(buildProjects.conversationId, conversationId), eq(buildProjects.userId, userId))).limit(1);
  if (!project) return null;
  const revisions = await activeDb.select().from(buildRevisions).where(eq(buildRevisions.projectId, project.id)).orderBy(asc(buildRevisions.number));
  const current = revisions.find((revision) => revision.number === project.currentRevision) ?? revisions.at(-1) ?? null;
  return {
    id: project.id,
    title: project.title,
    kind: project.kind,
    currentRevision: project.currentRevision,
    revisions: revisions.map((revision) => ({ revision: revision.number, createdAt: revision.createdAt, totalBytes: revision.totalBytes, files: (revision.files ?? []).length, restoredFrom: revision.restoredFrom ?? null })),
    current: current ? manifest(current) : null,
  };
}

/** One file of one of the person's versions, or null. */
export async function revisionFile(userId, projectId, number, filePath) {
  const found = await ownedRevision(userId, projectId, number);
  const wanted = safeProjectPath(filePath);
  if (!found || !wanted) return null;
  const file = (found.revision.files ?? []).find((entry) => entry.path === wanted);
  return file ? { path: file.path, content: file.content, type: file.type, revision: found.revision.number } : null;
}

/** All files of one of the person's versions, for the preview: { kind, entry, files }, or null. */
export async function revisionFiles(userId, projectId, number) {
  const found = await ownedRevision(userId, projectId, number);
  if (!found) return null;
  const files = (found.revision.files ?? []).filter((file) => safeProjectPath(file.path)).map((file) => ({ path: file.path, content: file.content }));
  return { kind: found.revision.kind, entry: found.revision.entry, files, revision: found.revision.number };
}

/** The whole version as a ZIP: exactly its files, under one folder named for the project, nothing added. */
export async function revisionZip(userId, projectId, number) {
  const found = await ownedRevision(userId, projectId, number);
  if (!found) return null;
  const folder = (found.project.title || "build").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "build";
  const zip = new JSZip();
  for (const file of found.revision.files ?? []) {
    const filePath = safeProjectPath(file.path);
    if (filePath) zip.file(`${folder}/${filePath}`, file.content);
  }
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return { buffer, name: `${folder}-v${found.revision.number}.zip` };
}

/** Restores an earlier version as a new version (history is never rewritten). Counts towards storage like any version. */
export async function restoreRevision(userId, projectId, number, { accountBytes } = {}) {
  const found = await ownedRevision(userId, projectId, number);
  if (!found) throw new BuildProjectError("That version was not found.", 404, "build_not_found");
  const { project, revision } = found;
  return saveRevision({ userId, conversationId: project.conversationId, kind: revision.kind, entry: revision.entry, files: revision.files, totalBytes: revision.totalBytes, accountBytes })
    .then(async (saved) => {
      await activeDb.update(buildRevisions).set({ restoredFrom: revision.number }).where(and(eq(buildRevisions.projectId, project.id), eq(buildRevisions.number, saved.revision)));
      return { ...saved, restoredFrom: revision.number };
    });
}

// What an edit's context is made of (2026-11-23). Every project type is treated the same way:
//   source     what a person or the model wrote and an edit must see: shown, in priority order, within the budget.
//   generated  made by the server from a source (the STL built from model.json): never shown, never carried: it is rebuilt on every save.
//   derived    output that is not source: lockfiles, bundles, minified files, source maps, build folders. Never shown; carried over as it is.
// Sources that do not fit the budget are named, not shown, and carried over unless the reply writes them. The essential source (the entry or
// the model description, and package.json for a React project) must fit within ESSENTIAL_MAX_BYTES: an edit is refused before any model call
// rather than made without it.
export const CONTEXT_BUDGET_BYTES = 36 * 1024;
export const ESSENTIAL_MAX_BYTES = 120 * 1024;
const DERIVED_NAME = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|composer\.lock|Gemfile\.lock|poetry\.lock)$/i;
const DERIVED_FOLDER = /(?:^|\/)(?:dist|build|out|coverage|node_modules|\.next|\.cache)\//i;
const DERIVED_FILE = /\.(?:min\.js|min\.css|map)$|\.bundle\.js$/i;

/** "generated", "derived" or "source" for one file of a version. `generated` is the set from generatedModelPaths. */
export function classifyBuildFile(filePath, generated = new Set()) {
  const lower = String(filePath).toLowerCase();
  if (generated.has(lower)) return "generated";
  if (DERIVED_NAME.test(lower) || DERIVED_FOLDER.test(lower) || DERIVED_FILE.test(lower)) return "derived";
  return "source";
}

const isEssential = (file, revision) => file.path === revision.entry || isModelSpecPath(file.path) || /(?:^|\/)package\.json$/i.test(file.path) && revision.kind === "react";
const priorityOf = (file, revision) => (file.path === revision.entry || isModelSpecPath(file.path) ? 0 : isEssential(file, revision) ? 1 : /^readme/i.test(file.path.split("/").pop()) ? 3 : 2);
const sizeOf = (file) => Number(file.bytes) || Buffer.byteLength(file.content ?? "", "utf8");

/**
 * The current project, for Tecton's context on a follow-up: the brief and the source files, within a budget.
 * Returns { text, revision, whole, tooLarge, carry, modelSpec }: `carry` is the files the reply may leave out and keep (derived output and
 * sources that did not fit), `tooLarge` is true when the essential source alone is over ESSENTIAL_MAX_BYTES, `modelSpec` is the 3D
 * description's text (to tell whether an edit changed the shape).
 */
export async function projectContext(userId, conversationId, { maxBytes = CONTEXT_BUDGET_BYTES } = {}) {
  const [project] = await activeDb.select().from(buildProjects).where(and(eq(buildProjects.conversationId, conversationId), eq(buildProjects.userId, userId))).limit(1);
  if (!project || !project.currentRevision) return null;
  const found = await ownedRevision(userId, project.id, project.currentRevision);
  if (!found) return null;
  const { revision } = found;
  const files = revision.files ?? [];
  const generated = generatedModelPaths(files);
  const kinds = new Map(files.map((file) => [file.path, classifyBuildFile(file.path, generated)]));
  const sources = files.filter((file) => kinds.get(file.path) === "source");
  const derived = files.filter((file) => kinds.get(file.path) === "derived").sort((a, b) => a.path.localeCompare(b.path));
  const generatedFiles = files.filter((file) => kinds.get(file.path) === "generated");
  const modelSpec = files.find((file) => isModelSpecPath(file.path))?.content ?? null;

  const essentialBytes = sources.filter((file) => isEssential(file, revision)).reduce((sum, file) => sum + sizeOf(file), 0);
  const base = { revision: revision.number, modelSpec };
  if (essentialBytes > ESSENTIAL_MAX_BYTES) return { ...base, text: "", whole: false, tooLarge: true, carry: [] };

  // Essential sources first, whatever the budget; then the rest in priority order while they fit.
  const ordered = [...sources].sort((a, b) => priorityOf(a, revision) - priorityOf(b, revision) || a.path.localeCompare(b.path));
  const shown = [];
  let used = 0;
  for (const file of ordered) {
    const bytes = sizeOf(file);
    if (isEssential(file, revision) || used + bytes <= maxBytes) { shown.push(file); used += bytes; }
  }
  const shownPaths = new Set(shown.map((file) => file.path));
  const omitted = sources.filter((file) => !shownPaths.has(file.path)).sort((a, b) => a.path.localeCompare(b.path));
  const carry = [...derived, ...omitted].map((file) => ({ path: file.path, content: file.content, bytes: sizeOf(file), type: file.type }));
  const whole = omitted.length === 0;
  // Shown in the order they were written, so the model reads the project as it was laid out.
  const display = sources.filter((file) => shownPaths.has(file.path));
  const names = (list) => list.map((file) => file.path).join(", ");
  // A saved 3D model's entry is the STL generated from its description; the description is what an edit writes, so it is the entry shown
  // (the header and the line below agreed on nothing before 2026-11-23, and a real model copied "model.stl" from the header).
  const describedBy = revision.kind === "model" ? files.find((file) => isModelSpecPath(file.path) && generatedStlPath(file.path).toLowerCase() === String(revision.entry).toLowerCase()) : null;
  const shownEntry = describedBy ? describedBy.path : revision.entry;
  const lines = [
    `The current project (version ${revision.number}, kind "${revision.kind}", entry "${shownEntry}"). Change it rather than starting again, and keep everything the person did not ask to change.`,
    project.brief ? `The request that started it: ${project.brief}` : "",
    `Files: ${names(sources.concat(derived))}.`,
    generatedFiles.length ? `Generated by the server from model.json, not written by you: ${names(generatedFiles)}. To change the 3D model, change its description (keep kind "model" and entry "${shownEntry}"); never write the STL.` : "",
    derived.length ? `Not shown (output, not source) and kept as it is unless you write it: ${names(derived)}.` : "",
    omitted.length ? `Too large to show here, and kept as it is unless you write it: ${names(omitted)}. Do not guess at a file you cannot see: if the change needs one of them, say which file in your summary instead.` : "",
    // Batch 5 (#18): a follow-up changes only what it needs. Before, every shown file had to be written back, so a small change to a real
    // project ran past the reply's length limit and failed. A 3D model is still written whole (its description is small and checked whole).
    revision.kind === "model"
      ? (carry.length
        ? "Write back every file shown below in the file format, changed or not (a shown file you leave out is removed). The files listed above as kept are carried over by VibhavOS: do not write them."
        : "Write the complete project back in the file format.")
      : "Make only the change asked for, with EDIT blocks (FIND text copied exactly from the files below), FILE blocks for new or mostly rewritten files, and DELETE lines for files to remove. Every file you do not mention is kept exactly as it is: do not write back files you are not changing.",
    ...display.map((file) => `<<<FILE path="${file.path}">>>\n${file.content}\n<<<END FILE>>>`),
  ].filter(Boolean);
  // The current files an edit is applied to (src/build/edits.js): everything but what the server generates.
  const current = { kind: revision.kind, entry: revision.entry, files: [...sources, ...derived].map((file) => ({ path: file.path, content: String(file.content ?? "") })) };
  return { ...base, text: lines.join("\n"), whole, tooLarge: false, carry, current };
}
