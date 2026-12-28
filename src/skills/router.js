import { exportSkill } from "./export.js";
import { runSkillAction } from "./actions.js";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { requireSession } from "../middleware/require-session.js";
import {
  listUserSkills,
  createUserSkill,
  updateUserSkill,
  deleteUserSkill,
  getUserSkill,
  findGitHubSkill,
} from "./service.js";
import { skillView } from "./format.js";
import { GitHubImportError, checkGitHubSkill, fetchGitHubSkill, previewGitHubSkills } from "./github.js";
import {
  parseMarkdownSkill,
  parseZipSkill,
  checkSkillConflict,
} from "./importer.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB
  },
});

export const skillsRouter = Router();

// All skills operations require an authenticated session
skillsRouter.use(requireSession);

/**
 * GET /api/skills
 * Returns all custom skills created by the current user.
 */
skillsRouter.get("/", async (req, res, next) => {
  try {
    const skills = await listUserSkills(req.user.id);
    res.json({ skills: skills.map((skill) => skillView(skill)) });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/skills
 * Creates a new skill.
 */
skillsRouter.post("/", async (req, res, next) => {
  try {
    const { name, description, instructions, settings, enabled, requiredTools, requiredConnectors, triggers, imageStyle, version, resources } = req.body || {};
    const skill = await createUserSkill(req.user.id, {
      name,
      description,
      instructions,
      settings, enabled, triggers, imageStyle, version, resources,
      requiredTools,
      requiredConnectors,
    });
    res.status(201).json({ skill: skillView(skill) });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/skills/upload-preview
 * Inspects and parses an uploaded .md or .zip skill package without persisting it,
 * returning validation status, instructions preview, resources, and name conflict info.
 */
skillsRouter.post("/upload-preview", upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: "No file was uploaded." });
    }

    const filename = req.file.originalname || "skill.md";
    const ext = path.extname(filename).toLowerCase();

    let parsed;
    if (ext === ".zip") {
      parsed = await parseZipSkill(req.file.buffer);
    } else if (ext === ".md" || ext === ".markdown" || ext === ".txt") {
      parsed = parseMarkdownSkill(req.file.buffer, filename);
    } else {
      return res.status(400).json({
        error: "Unsupported file format. Please upload a .md file or a .zip skill package.",
      });
    }

    const conflict = await checkSkillConflict(req.user.id, parsed.name);

    res.json({
      success: true,
      name: parsed.name,
      description: parsed.description,
      instructions: parsed.instructions,
      requiredConnectors: parsed.requiredConnectors,
      triggers: parsed.triggers ?? [],
      version: parsed.version ?? null,
      imageStyle: parsed.imageStyle ?? null,
      resources: parsed.resources,
      conflict,
    });
  } catch (error) {
    res.status(400).json({ error: error.message || "Failed to inspect skill package." });
  }
});

/**
 * POST /api/skills/import
 * Confirms and persists an imported skill with explicit conflict handling (rename / overwrite).
 */
skillsRouter.post("/import", async (req, res, next) => {
  try {
    const {
      name,
      description,
      instructions,
      requiredConnectors,
      triggers,
      version,
      imageStyle,
      resources,
      overwrite = false,
      skillId,
    } = req.body || {};

    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Skill name is required." });
    }

    let finalName = name.trim();
    const conflict = await checkSkillConflict(req.user.id, finalName);

    if (conflict) {
      if (overwrite) {
        if (skillId !== conflict.existingId) return res.status(409).json({ error: "The matching skill changed. Preview again." });
        const targetId = conflict.existingId;
        const updated = await updateUserSkill(req.user.id, targetId, {
          name: finalName,
          description,
          instructions,
          requiredConnectors,
          triggers,
          version,
          imageStyle,
          resources,
        }, { source: { source: "upload" } });
        return res.json({ skill: skillView(updated), updated: true });
      }
      // If not overwrite, auto-rename to avoid collision
      finalName = `${finalName} (Imported)`.slice(0, 80);
    }

    const skill = await createUserSkill(req.user.id, {
      name: finalName,
      description,
      instructions,
      requiredConnectors,
      triggers,
      version,
      imageStyle,
      resources,
      enabled: true, settings:{automatic:false, references:false},
    }, { source: { source: "upload" } });

    res.status(201).json({ skill: skillView(skill), created: true });
  } catch (error) {
    res.status(400).json({ error: error.message || "Failed to import skill." });
  }
});

// ---- GitHub (github.js): the server fetches everything it installs; the page only sends the link and the chosen SKILL.md path. ----------
const githubError = (error, res, next) => (error instanceof GitHubImportError ? res.status(error.status).json({ error: error.message, code: error.code }) : next(error));

/** POST /api/skills/github/preview { url }: the skills a link offers, and which of them are already installed. Installs nothing. */
skillsRouter.post("/github/preview", async (req, res, next) => {
  try {
    const preview = await previewGitHubSkills(req.body?.url);
    const installed = await listUserSkills(req.user.id);
    const skills = preview.skills.map((skill) => {
      const existing = installed.find((entry) => entry.source === "github" && entry.sourcePath === skill.path && String(entry.sourceUrl ?? "").split("/").slice(0, 5).join("/") === `https://github.com/${preview.owner}/${preview.repo}` && (!entry.sourceRef || entry.sourceRef === preview.ref));
      return { ...skill, installed: existing ? { id: existing.id, sha: existing.sourceSha, upToDate: existing.sourceSha === preview.sha } : null };
    });
    res.json({ ...preview, skills });
  } catch (error) { githubError(error, res, next); }
});

/** POST /api/skills/github/install { url, path?, overwrite? }: installs one skill from the link (or updates the same one if installed). */
skillsRouter.post("/github/install", async (req, res, next) => {
  try {
    const fetched = await fetchGitHubSkill(req.body?.url, { skillPath: typeof req.body?.path === "string" ? req.body.path : null });
    if (req.body?.sha !== fetched.sourceSha) return res.status(409).json({ error: "The source changed. Preview this repository again." });
    const source = { source: "github", sourceUrl: fetched.sourceUrl, sourcePath: fetched.sourcePath, sourceRef: fetched.sourceRef, sourceSha: fetched.sourceSha };
    const fields = { description: fetched.description, instructions: fetched.instructions, requiredConnectors: fetched.requiredConnectors, triggers: fetched.triggers, version: fetched.version, imageStyle: fetched.imageStyle, resources: fetched.resources };
    const same = await findGitHubSkill(req.user.id, fetched.sourceUrl, fetched.sourcePath);
    if (same) {
      const updated = await updateUserSkill(req.user.id, same.id, fields, { source });
      return res.json({ skill: skillView(updated), updated: true, skippedResources: fetched.skippedResources });
    }
    const conflict = await checkSkillConflict(req.user.id, fetched.name);
    if (conflict && req.body?.overwrite === true) {
      const updated = await updateUserSkill(req.user.id, conflict.existingId, { name: fetched.name, ...fields }, { source });
      return res.json({ skill: skillView(updated), updated: true, skippedResources: fetched.skippedResources });
    }
    const name = conflict ? `${fetched.name} (GitHub)`.slice(0, 80) : fetched.name;
    const skill = await createUserSkill(req.user.id, { name, ...fields, enabled: true, settings:{automatic:false, references:false} }, { source });
    res.status(201).json({ skill: skillView(skill), created: true, renamed: Boolean(conflict), skippedResources: fetched.skippedResources });
  } catch (error) { githubError(error, res, next); }
});

skillsRouter.get("/:id/export", async (req, res, next) => {
  try {
    const skill = await getUserSkill(req.user.id, req.params.id);
    if (!skill) return res.status(404).json({ error: "Skill not found." });
    res.set("Cache-Control", "private, no-store").attachment("skill.zip").send(await exportSkill(skill));
  } catch (error) { next(error); }
});

skillsRouter.post("/:id/run", async (req, res, next) => {
  try {
    const skill = await getUserSkill(req.user.id, req.params.id);
    if (!skill) return res.status(404).json({ error: "Skill not found." });
    const input = req.body?.input;
    if (typeof input !== "string" || !input.trim() || input.length > 50000)
      return res.status(400).json({ error: "Enter up to 50,000 characters." });
    const execution = runSkillAction(skill, input);
    if (!execution) return res.status(409).json({ error: "Enable the skill and choose a local action first." });
    res.set("Cache-Control", "private, no-store").json(execution);
  } catch (error) { next(error); }
});

/** GET /api/skills/:id: one skill, with its reference files' text. */
skillsRouter.get("/:id", async (req, res, next) => {
  try {
    const skill = await getUserSkill(req.user.id, req.params.id);
    if (!skill) return res.status(404).json({ error: "Skill not found." });
    res.json({ skill: skillView(skill, { withResourceText: true }) });
  } catch (error) { next(error); }
});

/** POST /api/skills/:id/check-update: whether a GitHub skill's source has a newer commit. Changes nothing. */
skillsRouter.post("/:id/check-update", async (req, res, next) => {
  try {
    const skill = await getUserSkill(req.user.id, req.params.id);
    if (!skill) return res.status(404).json({ error: "Skill not found." });
    const status = await checkGitHubSkill(skill);
    res.json({ updateAvailable: status.changed, installedSha: skill.sourceSha, latestSha: status.sha, ref: status.ref });
  } catch (error) { githubError(error, res, next); }
});

/** POST /api/skills/:id/update: brings a GitHub skill up to its source's latest commit. Its name and on/off setting are kept. */
skillsRouter.post("/:id/update", async (req, res, next) => {
  try {
    const skill = await getUserSkill(req.user.id, req.params.id);
    if (!skill) return res.status(404).json({ error: "Skill not found." });
    if (skill.source !== "github" || !skill.sourceUrl) return res.status(400).json({ error: "This skill wasn't installed from GitHub.", code: "skill-not-from-github" });
    const fetched = await fetchGitHubSkill(skill.sourceUrl, { skillPath: skill.sourcePath, ref: skill.sourceRef });
    if (req.body?.sha !== fetched.sourceSha) return res.status(409).json({ error: "The source changed. Check for updates again." });
    const previousVersion = skill.version;
    const previousSha = skill.sourceSha;
    const updated = await updateUserSkill(req.user.id, skill.id, {
      description: fetched.description, instructions: fetched.instructions, requiredConnectors: fetched.requiredConnectors, triggers: fetched.triggers,
      version: fetched.version, imageStyle: fetched.imageStyle, resources: fetched.resources,
    }, { source: { source: "github", sourceUrl: skill.sourceUrl, sourcePath: skill.sourcePath, sourceRef: skill.sourceRef, sourceSha: fetched.sourceSha } });
    res.json({ skill: skillView(updated), changed: previousSha !== fetched.sourceSha, previousSha, previousVersion, skippedResources: fetched.skippedResources });
  } catch (error) { githubError(error, res, next); }
});

/**
 * PUT /api/skills/:id
 * Updates an existing skill.
 */
skillsRouter.put("/:id", async (req, res, next) => {
  try {
    const skill = await updateUserSkill(req.user.id, req.params.id, req.body || {});
    res.json({ skill: skillView(skill) });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/skills/:id
 * Deletes a skill.
 */
skillsRouter.delete("/:id", async (req, res, next) => {
  try {
    const success = await deleteUserSkill(req.user.id, req.params.id);
    if (!success) {
      return res.status(404).json({ error: "Skill not found." });
    }
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});
