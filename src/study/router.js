// The Study library, at /api/study: subjects, saved sets, spaced review, study files, and the opt-in learning profile (roadmap 26-29).
// docs/study-library.md describes it. Nothing here calls a model or costs credits.
import express from "express";
import rateLimit from "express-rate-limit";
import { db } from "../db/client.js";
import { requireSession } from "../middleware/require-session.js";
import { findConversationDocuments } from "../uploads/service.js";
import { FEEDBACK_IDS, validateStudyProfileChange } from "../../frontend/src/study/study-profile.js";
import { dayIn } from "./schedule.js";
import * as profiles from "./profile.js";
import { checkSources } from "./sources.js";
import * as store from "./store.js";
import * as check from "./validate.js";

const { StudyError } = check;

// Unexpected errors go on to the app's error handler without their message: a database error's message can quote the parameters it was
// given, which here are someone's notes and cards.
function withoutDetails(error) {
  const safe = new Error("Study library request failed.");
  const code = error?.code ?? error?.cause?.code;
  if (typeof code === "string") safe.code = code;
  return safe;
}

export function createStudyRouter({ database = db, now = () => new Date(), session = requireSession, documents = findConversationDocuments, perMinute = 240 } = {}) {
  const router = express.Router();
  router.use(session);
  router.use(rateLimit({
    windowMs: 60_000, limit: perMinute, standardHeaders: "draft-8", legacyHeaders: false, keyGenerator: (req) => `user:${req.authSession.user.id}`,
    message: { error: "That's a lot at once. Wait a moment and try again.", code: "rate_limited" },
  }));
  router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

  const route = (work) => async (req, res, next) => {
    try { await work(req, res, req.authSession.user.id); } catch (error) { next(error); }
  };
  const today = (value) => dayIn(check.timeZone(value), now());
  // An id that isn't one can't belong to anyone.
  const idOf = (value, what) => { if (!check.isUuid(value)) throw check.notFound(what); return value.toLowerCase(); };

  // A quotation is checked when its card is saved, while the conversation's files are at hand: `found` says whether its words were in one of
  // them. It is the server's own finding, never what was sent.
  const withCheckedSources = async (userId, conversationId, entries) => {
    const quoted = entries.filter((entry) => entry.content.source);
    if (!quoted.length || !conversationId) return entries;
    const results = checkSources(quoted.map((entry) => entry.content.source), await documents(userId, conversationId));
    quoted.forEach((entry, index) => { if (["found", "missing"].includes(results[index].status)) Object.assign(entry.content.source, { found: results[index].status === "found", ...(results[index].file ? { name: results[index].file.slice(0, 200) } : {}) }); });
    return entries;
  };

  /* -- Library ----------------------------------------------------------- */

  router.get("/", route(async (req, res, userId) => {
    const [library, profile] = await Promise.all([store.readLibrary(database, { userId, today: today(req.query.timeZone) }), profiles.loadStudyProfile(database, userId)]);
    res.json({ ...library, ...profiles.profileResponse(profile) });
  }));

  router.get("/export", route(async (_req, res, userId) => {
    const library = await store.studyForExport(userId, database);
    res.set("Content-Disposition", 'attachment; filename="vibhavgpt-study-library.json"');
    res.json({ exportedAt: now().toISOString(), ...library });
  }));

  // Everything in the library and every answer given. The learning profile is separate and has its own delete.
  router.delete("/", route(async (_req, res, userId) => {
    await database.transaction((tx) => store.deleteStudyData(tx, userId, { keepProfile: true }));
    res.status(204).end();
  }));

  /* -- Subjects ---------------------------------------------------------- */

  router.post("/subjects", route(async (req, res, userId) => {
    const body = check.body(req.body);
    const day = today(body.timeZone);
    res.status(201).json({ subject: await store.createSubject(database, { userId, name: check.subjectName(body.name), goal: check.subjectGoal(body.goal), targetDate: check.targetDate(body.targetDate, day) }) });
  }));

  router.patch("/subjects/:subjectId", route(async (req, res, userId) => {
    const subjectId = idOf(req.params.subjectId, "subject");
    const body = check.body(req.body);
    const day = today(body.timeZone);
    const changes = {};
    if (body.name !== undefined) changes.name = check.subjectName(body.name);
    if (body.goal !== undefined) changes.goal = check.subjectGoal(body.goal);
    if (body.targetDate !== undefined) changes.targetDate = check.targetDate(body.targetDate, day);
    res.json({ subject: await store.updateSubject(database, { userId, subjectId, changes }) });
  }));

  router.delete("/subjects/:subjectId", route(async (req, res, userId) => {
    await store.deleteSubject(database, { userId, subjectId: idOf(req.params.subjectId, "subject") });
    res.status(204).end();
  }));

  /* -- Sets -------------------------------------------------------------- */

  router.post("/sets", route(async (req, res, userId) => {
    const body = check.body(req.body);
    const day = today(body.timeZone);
    const kind = check.setKind(body.kind);
    const conversationId = check.optionalUuid(body.conversationId, "conversationId");
    const { id, created } = await store.createSet(database, {
      userId, id: body.id === undefined ? undefined : check.uuid(body.id, "id"), kind, title: check.setTitle(body.title),
      body: kind === "note" ? check.noteBody(body.body) : null, subjectId: check.optionalUuid(body.subjectId, "subjectId"),
      conversationId, entries: await withCheckedSources(userId, conversationId, check.entries(body.entries, kind)),
    });
    res.status(created ? 201 : 200).json(await store.readSet(database, { userId, setId: id, today: day }));
  }));

  router.get("/sets/:setId", route(async (req, res, userId) => res.json(await store.readSet(database, { userId, setId: idOf(req.params.setId), today: today(req.query.timeZone) }))));

  router.patch("/sets/:setId", route(async (req, res, userId) => {
    const setId = idOf(req.params.setId);
    const body = check.body(req.body);
    const day = today(body.timeZone);
    const changes = {};
    if (body.title !== undefined) changes.title = check.setTitle(body.title);
    if (body.body !== undefined) changes.body = check.noteBody(body.body);
    if (body.subjectId !== undefined) changes.subjectId = check.optionalUuid(body.subjectId, "subjectId");
    await store.updateSet(database, { userId, setId, changes });
    res.json(await store.readSet(database, { userId, setId, today: day }));
  }));

  router.delete("/sets/:setId", route(async (req, res, userId) => {
    await store.deleteSet(database, { userId, setId: idOf(req.params.setId) });
    res.status(204).end();
  }));

  router.delete("/sets/:setId/answers", route(async (req, res, userId) => {
    await store.resetSet(database, { userId, setId: idOf(req.params.setId) });
    res.status(204).end();
  }));

  router.post("/sets/:setId/entries", route(async (req, res, userId) => {
    const setId = idOf(req.params.setId);
    const body = check.body(req.body);
    const day = today(body.timeZone);
    await store.addEntries(database, { userId, setId, entries: check.entries(body.entries, "flashcards") });
    res.status(201).json(await store.readSet(database, { userId, setId, today: day }));
  }));

  // One card or question, corrected or removed by the learner.
  router.patch("/entries/:entryId", route(async (req, res, userId) => {
    const entryId = idOf(req.params.entryId, "card");
    const body = check.body(req.body);
    const day = today(body.timeZone);
    const setId = await store.updateEntry(database, { userId, entryId, entry: check.entry(body.entry) });
    res.json(await store.readSet(database, { userId, setId, today: day }));
  }));

  router.delete("/entries/:entryId", route(async (req, res, userId) => {
    const day = today(check.body(req.body).timeZone);
    const setId = await store.deleteEntry(database, { userId, entryId: idOf(req.params.entryId, "card") });
    res.json(await store.readSet(database, { userId, setId, today: day }));
  }));

  /* -- Review ------------------------------------------------------------ */

  router.get("/review", route(async (req, res, userId) => {
    const fresh = Number.parseInt(req.query.fresh ?? "10", 10);
    if (!Number.isInteger(fresh) || fresh < 0 || fresh > 200) throw new StudyError(400, "bad_request", "fresh must be from 0 to 200.");
    res.json(await store.readReview(database, {
      userId, today: today(req.query.timeZone), fresh,
      setId: req.query.setId === undefined ? null : idOf(req.query.setId), subjectId: req.query.subjectId === undefined ? null : idOf(req.query.subjectId, "subject"),
    }));
  }));

  router.post("/answers", route(async (req, res, userId) => {
    const event = check.answerEvent(req.body);
    res.json(await store.saveAnswer(database, { userId, event, today: today(req.body.timeZone) }));
  }));

  router.delete("/answers/:clientEventId", route(async (req, res, userId) => {
    const clientEventId = idOf(req.params.clientEventId, "answer");
    res.json(await store.undoAnswer(database, { userId, clientEventId, today: today(check.body(req.body).timeZone) }));
  }));

  /* -- Files ------------------------------------------------------------- */

  router.patch("/materials/:attachmentId", route(async (req, res, userId) => {
    await store.moveMaterial(database, { userId, attachmentId: idOf(req.params.attachmentId, "file"), subjectId: check.optionalUuid(check.body(req.body).subjectId, "subjectId") });
    res.status(204).end();
  }));

  // Whether the quotations on a reply's cards are really in the conversation's files. Someone else's conversation has no files to find.
  router.post("/source-check", route(async (req, res, userId) => {
    const body = check.body(req.body);
    const sources = check.sources(body.sources);
    const files = await documents(userId, check.uuid(body.conversationId, "conversationId"));
    res.json({ results: checkSources(sources, files) });
  }));

  /* -- Learning profile -------------------------------------------------- */

  router.get("/profile", route(async (_req, res, userId) => res.json(profiles.profileResponse(await profiles.loadStudyProfile(database, userId)))));

  router.patch("/profile", route(async (req, res, userId) => {
    const checked = validateStudyProfileChange(req.body);
    if (!checked.ok) throw new StudyError(400, checked.code, checked.error);
    res.json(profiles.profileResponse(await profiles.changeStudyProfile(database, userId, checked)));
  }));

  router.delete("/profile", route(async (_req, res, userId) => {
    await profiles.deleteStudyProfile(database, userId);
    res.json(profiles.profileResponse(null));
  }));

  // What was tapped under a Study reply. Counted only while the profile is on; `counted: false` means nothing was kept.
  router.post("/feedback", route(async (req, res, userId) => {
    const { signal } = check.body(req.body);
    if (!FEEDBACK_IDS.includes(signal)) throw new StudyError(400, "bad_request", "That feedback is not available.");
    const profile = await profiles.addStudyFeedback(database, userId, signal);
    res.json({ counted: profile !== null, ...profiles.profileResponse(profile) });
  }));

  router.use((_req, res) => res.status(404).json({ error: "Not found." }));

  router.use((error, _req, res, next) => {
    if (error instanceof StudyError && !res.headersSent) return res.status(error.status).json({ error: error.message, code: error.code, ...error.extra });
    return next(withoutDetails(error));
  });
  return router;
}
