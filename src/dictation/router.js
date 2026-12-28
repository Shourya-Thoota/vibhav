import { Router } from "express";
import multer from "multer";
import { db } from "../db/client.js";
import { loadOptionalSession, requireSession } from "../middleware/require-session.js";
import {
  AUDIO_TYPES, DictationError, MAX_CLIP_BYTES, MAX_CLIP_SECONDS, baseAudioType, createPersistentDictationBudget, dictationCloudEnabled, measureClip, transcribeClip,
} from "./service.js";

// /api/dictation (Batch 3B #30): whether cloud dictation is on, and the one transcription call. See service.js for the safeguards.
// The daily allowance is kept in the database by default (dictation_usage), so a restart or a second server cannot reset it. It is read
// only for a clip that passed every other check, so while cloud dictation is off nothing here touches the database.
export function createDictationRouter({ env = process.env, fetchImpl = fetch, budget = createPersistentDictationBudget({ database: db }), session = [loadOptionalSession, requireSession] } = {}) {
  const router = Router();
  // Memory storage: the clip lives only for this request and is never written to disk.
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fileSize: MAX_CLIP_BYTES, fields: 1, parts: 2 },
    fileFilter: (_req, file, done) => done(null, AUDIO_TYPES.includes(baseAudioType(file.mimetype))),
  });

  router.use(...[session].flat());

  router.get("/config", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ cloud: dictationCloudEnabled(env), maxSeconds: MAX_CLIP_SECONDS });
  });

  router.post("/transcribe", (req, res, next) => {
    if (!dictationCloudEnabled(env)) return res.status(404).json({ error: "Cloud dictation isn't available." });
    if (req.get("x-dictation-consent") !== "granted") return res.status(428).json({ error: "Agree to cloud dictation before sending audio." });
    return upload.single("audio")(req, res, (error) => {
      if (error?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: `A dictation can be up to ${MAX_CLIP_SECONDS} seconds.` });
      if (error) return res.status(400).json({ error: "The recording couldn't be read." });
      if (!req.file) return res.status(415).json({ error: "That recording format isn't supported." });
      return handleClip(req, res, next);
    });
  });

  async function handleClip(req, res, next) {
    try {
      // Measured from the audio itself before anything is counted or sent: too long, or a length that cannot be read, is refused here.
      const seconds = measureClip(req.file.buffer, req.file.mimetype);
      const allowed = await budget.take(req.authSession.user.id, seconds);
      if (!allowed.ok) {
        req.file.buffer = null;
        const message = allowed.reason === "daily"
          ? "You've reached today's cloud dictation limit. Built-in dictation still works."
          : "Too many dictations at once. Wait a moment, then try again.";
        return res.status(429).json({ error: message });
      }
      const controller = new AbortController();
      // The response's close, not the request's: the request emits close as soon as its body has been read, which would cancel every clip.
      res.on("close", () => { if (!res.writableEnded) controller.abort(); });
      const text = await transcribeClip({ audio: req.file.buffer, mime: req.file.mimetype, language: String(req.body?.language ?? "auto"), env, fetchImpl, signal: controller.signal });
      req.file.buffer = null;
      res.set("Cache-Control", "no-store");
      return res.json({ text, remaining: allowed.remaining });
    } catch (failure) {
      if (req.file) req.file.buffer = null;
      if (failure instanceof DictationError) return res.status(failure.status).json({ error: failure.message });
      return next(failure);
    }
  }

  return router;
}
