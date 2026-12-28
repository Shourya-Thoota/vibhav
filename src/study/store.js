// Everything the Study library reads and writes. Every statement is limited to the signed-in account (user_id), either on the row itself
// or through the set that owns the entry, so another account's id behaves exactly like one that never existed: 404.
//
// Statements run through drizzle with bound parameters. Nothing here logs, and the router turns an unexpected database error into one
// that carries no parameters, so a learner's cards and notes never reach a log or error monitoring.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { LIMITS } from "./config.js";
import { addDays, afterAnswer, dueDay, isDue } from "./schedule.js";
import { StudyError, notFound, tooMany } from "./validate.js";
import { deleteStudyProfile, loadStudyProfile } from "./profile.js";

const rows = async (database, query) => (await database.execute(query)).rows;
const first = async (database, query) => (await rows(database, query))[0] ?? null;
const iso = (value) => (value === null || value === undefined ? null : new Date(value).toISOString());
const progressOf = (row) => (row.step === null || row.step === undefined ? null : { step: row.step, dueOn: row.due_on, answeredOn: row.answered_on, lastCorrect: row.last_correct });
const PROGRESS = sql`p.step, p.due_on::text AS due_on, p.answered_on::text AS answered_on, p.last_correct`;

export const EVIDENCE_DAYS = 30;
export const SCHEDULE_DAYS = 14;

// One person's limits are counted and used up one request at a time.
const lockUser = (tx, userId) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`study:${userId}`}, 0))`);

/* -- Reading ------------------------------------------------------------- */

const subjectView = (row) => ({ id: row.id, name: row.name, goal: row.goal, targetDate: row.target_date, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) });
const setView = (row) => ({
  id: row.id, subjectId: row.subject_id, kind: row.kind, title: row.title, conversationId: row.conversation_id, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
});

/** The whole library at a glance: subjects, sets with what is due and how it has gone, uploaded study files, and the days ahead. */
export async function readLibrary(database, { userId, today }) {
  const since = addDays(today, 1 - EVIDENCE_DAYS);
  const [subjects, sets, groups, answers, materials, session] = await Promise.all([
    rows(database, sql`SELECT id, name, goal, target_date::text AS target_date, created_at, updated_at FROM study_subjects WHERE user_id = ${userId} ORDER BY lower(name), id`),
    rows(database, sql`SELECT id, subject_id, kind, title, conversation_id, created_at, updated_at, left(body, 200) AS excerpt FROM study_sets WHERE user_id = ${userId} ORDER BY created_at DESC, id`),
    // Entries with the same progress are one row, so this stays small however many there are.
    rows(database, sql`SELECT e.set_id, ${PROGRESS}, count(*)::int AS count
      FROM study_entries e JOIN study_sets s ON s.id = e.set_id AND s.user_id = ${userId}
      LEFT JOIN study_progress p ON p.entry_id = e.id AND p.user_id = ${userId}
      GROUP BY e.set_id, p.step, p.due_on, p.answered_on, p.last_correct`),
    // What the evidence is: the first answer to each entry on each day. Going over a card again minutes after seeing its answer shows little.
    rows(database, sql`SELECT e.set_id, coalesce(e.content->>'level', '') AS level, count(*)::int AS answers, count(*) FILTER (WHERE a.correct AND NOT a.hinted)::int AS unaided,
        count(*) FILTER (WHERE a.self_marked)::int AS self_marked, max(a.answered_on)::text AS last_on
      FROM (SELECT DISTINCT ON (entry_id, answered_on) entry_id, answered_on, correct, hinted, self_marked FROM study_answers
        WHERE user_id = ${userId} AND undone_at IS NULL AND answered_on >= ${since} ORDER BY entry_id, answered_on, id) a
      JOIN study_entries e ON e.id = a.entry_id GROUP BY e.set_id, 2`),
    readMaterials(database, userId),
    first(database, sql`SELECT c.id, c.title, c.updated_at FROM conversations c WHERE c.user_id = ${userId} AND c.mode = 'study' AND c.temporary = false
      AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id) ORDER BY c.updated_at DESC, c.id LIMIT 1`),
  ]);
  const targets = new Map(subjects.map((subject) => [subject.id, subject.target_date]));
  const bySet = Map.groupBy(groups, (group) => group.set_id);
  const answersBySet = Map.groupBy(answers, (answer) => answer.set_id);
  const days = new Map();
  const listed = sets.map((set) => {
    const targetDate = targets.get(set.subject_id) ?? null;
    const counts = { entries: 0, fresh: 0, due: 0, lastRight: 0, lastWrong: 0, nextDueOn: null };
    for (const group of bySet.get(set.id) ?? []) {
      const progress = progressOf(group);
      counts.entries += group.count;
      if (!progress) { counts.fresh += group.count; continue; }
      counts[progress.lastCorrect ? "lastRight" : "lastWrong"] += group.count;
      const day = dueDay(progress, { targetDate, today });
      if (day === null) continue;
      if (isDue(day, today)) counts.due += group.count;
      else if (counts.nextDueOn === null || day < counts.nextDueOn) counts.nextDueOn = day;
      const on = day < today ? today : day;
      days.set(on, (days.get(on) ?? 0) + group.count);
    }
    const recent = answersBySet.get(set.id) ?? [];
    const sum = (field) => recent.reduce((total, row) => total + row[field], 0);
    return {
      ...setView(set), ...(set.kind === "note" ? { excerpt: set.excerpt } : counts),
      recent: {
        answers: sum("answers"), unaided: sum("unaided"), selfMarked: sum("self_marked"), lastOn: recent.map((row) => row.last_on).sort().at(-1) ?? null,
        levels: recent.filter((row) => row.level).map(({ level, answers: count, unaided }) => ({ level, answers: count, unaided })),
      },
    };
  });
  const last = addDays(today, SCHEDULE_DAYS - 1);
  return {
    today, evidenceDays: EVIDENCE_DAYS, limits: LIMITS,
    subjects: subjects.map(subjectView), sets: listed, materials,
    // The study session to go back to: the newest one with something in it.
    lastSession: session ? { id: session.id, title: session.title, updatedAt: iso(session.updated_at) } : null,
    schedule: Array.from({ length: SCHEDULE_DAYS }, (_, index) => addDays(today, index)).map((date) => ({ date, count: days.get(date) ?? 0 })),
    later: [...days].filter(([date]) => date > last).reduce((total, [, count]) => total + count, 0),
  };
}

async function readMaterials(database, userId) {
  const from = sql`FROM attachments a JOIN conversations c ON c.id = a.conversation_id AND c.mode = 'study' AND c.temporary = false
      LEFT JOIN study_materials m ON m.attachment_id = a.id AND m.user_id = ${userId}
      WHERE a.user_id = ${userId} AND a.kind = 'document'`;
  const [files, count] = await Promise.all([
    rows(database, sql`SELECT a.id, coalesce(a.display_name, a.original_name) AS name, a.size_bytes, a.created_at, c.id AS conversation_id, c.title, m.subject_id ${from} ORDER BY a.created_at DESC, a.id LIMIT ${LIMITS.materialsListed}`),
    first(database, sql`SELECT count(*)::int AS total ${from}`),
  ]);
  return { total: count.total, files: files.map((file) => ({ id: file.id, name: file.name, sizeBytes: file.size_bytes, createdAt: iso(file.created_at), conversation: { id: file.conversation_id, title: file.title }, subjectId: file.subject_id })) };
}

const ownSet = async (database, { userId, setId }) => {
  const set = await first(database, sql`SELECT s.id, s.subject_id, s.kind, s.title, s.body, s.conversation_id, s.created_at, s.updated_at, u.target_date::text AS target_date
    FROM study_sets s LEFT JOIN study_subjects u ON u.id = s.subject_id WHERE s.id = ${setId} AND s.user_id = ${userId}`);
  if (!set) throw notFound();
  return set;
};

const entryView = (row, { targetDate, today }) => {
  const progress = progressOf(row);
  const due = dueDay(progress, { targetDate, today });
  return { id: row.id, setId: row.set_id, kind: row.kind, ...row.content, progress: progress ? { step: progress.step, lastCorrect: progress.lastCorrect, answeredOn: progress.answeredOn, dueOn: due } : null };
};

export async function readSet(database, { userId, setId, today }) {
  const set = await ownSet(database, { userId, setId });
  const entries = await rows(database, sql`SELECT e.id, e.set_id, e.kind, e.content, ${PROGRESS} FROM study_entries e
    LEFT JOIN study_progress p ON p.entry_id = e.id AND p.user_id = ${userId} WHERE e.set_id = ${setId} ORDER BY e.position, e.id`);
  return { today, set: { ...setView(set), ...(set.kind === "note" ? { body: set.body } : {}) }, entries: entries.map((entry) => entryView(entry, { targetDate: set.target_date, today })) };
}

/**
 * What to go over now: everything due, oldest first, then up to `fresh` entries never answered, in the order they were saved. For one set,
 * one subject, or the whole library. `freshLeft` says how many more new ones there are, so nothing is left out unsaid.
 */
export async function readReview(database, { userId, today, setId = null, subjectId = null, fresh = 10 }) {
  if (setId) await ownSet(database, { userId, setId });
  const entries = await rows(database, sql`SELECT e.id, e.set_id, e.kind, e.content, s.title, u.target_date::text AS target_date, ${PROGRESS}
    FROM study_entries e JOIN study_sets s ON s.id = e.set_id AND s.user_id = ${userId}
    LEFT JOIN study_subjects u ON u.id = s.subject_id
    LEFT JOIN study_progress p ON p.entry_id = e.id AND p.user_id = ${userId}
    WHERE ${setId ? sql`s.id = ${setId}` : subjectId ? sql`s.subject_id = ${subjectId}` : sql`true`}
      AND (p.entry_id IS NULL OR p.due_on <= ${today} OR u.target_date IS NOT NULL)
    ORDER BY s.created_at, s.id, e.position, e.id`);
  const view = (row) => ({ ...entryView(row, { targetDate: row.target_date, today }), setTitle: row.title });
  const seen = entries.filter((row) => row.step !== null).map(view).filter((entry) => isDue(entry.progress.dueOn, today)).sort((a, b) => (a.progress.dueOn < b.progress.dueOn ? -1 : a.progress.dueOn > b.progress.dueOn ? 1 : 0));
  const unseen = entries.filter((row) => row.step === null);
  return { today, due: seen, fresh: unseen.slice(0, fresh).map(view), freshLeft: Math.max(0, unseen.length - fresh) };
}

/* -- Subjects ------------------------------------------------------------ */

const nameTaken = (error) => (error?.code ?? error?.cause?.code) === "23505";
const duplicate = () => new StudyError(409, "name_taken", "You already have a subject with that name.");

export async function createSubject(database, { userId, name, goal, targetDate }) {
  return database.transaction(async (tx) => {
    await lockUser(tx, userId);
    const { count } = await first(tx, sql`SELECT count(*)::int AS count FROM study_subjects WHERE user_id = ${userId}`);
    if (count >= LIMITS.subjects) throw tooMany("subjects", LIMITS.subjects);
    const row = await first(tx, sql`INSERT INTO study_subjects (user_id, name, goal, target_date) VALUES (${userId}, ${name}, ${goal}, ${targetDate})
      ON CONFLICT (user_id, lower(name)) DO NOTHING RETURNING id, name, goal, target_date::text AS target_date, created_at, updated_at`);
    if (!row) throw duplicate();
    return subjectView(row);
  });
}

export async function updateSubject(database, { userId, subjectId, changes }) {
  const set = [sql`updated_at = now()`];
  for (const [field, column] of [["name", "name"], ["goal", "goal"], ["targetDate", "target_date"]]) if (changes[field] !== undefined) set.push(sql`${sql.identifier(column)} = ${changes[field]}`);
  try {
    const row = await first(database, sql`UPDATE study_subjects SET ${sql.join(set, sql`, `)} WHERE id = ${subjectId} AND user_id = ${userId} RETURNING id, name, goal, target_date::text AS target_date, created_at, updated_at`);
    if (!row) throw notFound("subject");
    return subjectView(row);
  } catch (error) { throw nameTaken(error) ? duplicate() : error; }
}

/** Deletes the subject only. Its sets and files stay, without a subject. */
export async function deleteSubject(database, { userId, subjectId }) {
  if (!await first(database, sql`DELETE FROM study_subjects WHERE id = ${subjectId} AND user_id = ${userId} RETURNING id`)) throw notFound("subject");
}

async function checkSubject(database, { userId, subjectId }) {
  if (subjectId && !await first(database, sql`SELECT id FROM study_subjects WHERE id = ${subjectId} AND user_id = ${userId}`)) throw notFound("subject");
}

/* -- Sets ---------------------------------------------------------------- */

/** Saves a set. `id` comes from the app, so the same save sent twice is one set. Returns { id, created }. */
export async function createSet(database, { userId, id = randomUUID(), kind, title, body = null, subjectId = null, conversationId = null, entries = [] }) {
  return database.transaction(async (tx) => {
    await lockUser(tx, userId);
    const here = await first(tx, sql`SELECT user_id FROM study_sets WHERE id = ${id}`);
    if (here) { if (here.user_id !== userId) throw notFound(); return { id, created: false }; }
    const { count } = await first(tx, sql`SELECT count(*)::int AS count FROM study_sets WHERE user_id = ${userId}`);
    if (count >= LIMITS.sets) throw tooMany("sets and notes", LIMITS.sets);
    await checkSubject(tx, { userId, subjectId });
    // The conversation it came from is kept only when it is the person's own and will still be there: never another account's, never a temporary one.
    const from = conversationId ? await first(tx, sql`SELECT id FROM conversations WHERE id = ${conversationId} AND user_id = ${userId} AND temporary = false`) : null;
    await tx.execute(sql`INSERT INTO study_sets (id, user_id, subject_id, kind, title, body, conversation_id) VALUES (${id}, ${userId}, ${subjectId}, ${kind}, ${title}, ${body}, ${from?.id ?? null})`);
    await insertEntries(tx, { setId: id, entries, after: 0 });
    return { id, created: true };
  });
}

async function insertEntries(tx, { setId, entries, after }) {
  if (!entries.length) return;
  await tx.execute(sql`INSERT INTO study_entries (set_id, position, kind, content)
    SELECT ${setId}::uuid, (${after}::int + ordinality - 1)::int, value->>'kind', value->'content' FROM jsonb_array_elements(${JSON.stringify(entries)}::jsonb) WITH ORDINALITY`);
}

/** Adds cards or questions to the end of a set. */
export async function addEntries(database, { userId, setId, entries }) {
  await database.transaction(async (tx) => {
    await lockUser(tx, userId);
    const set = await ownSet(tx, { userId, setId });
    if (set.kind === "note") throw new StudyError(400, "bad_request", "A note has no cards.");
    const { count, last } = await first(tx, sql`SELECT count(*)::int AS count, coalesce(max(position), -1)::int AS last FROM study_entries WHERE set_id = ${setId}`);
    if (count + entries.length > LIMITS.entriesPerSet) throw new StudyError(409, "limit_reached", `A set can have up to ${LIMITS.entriesPerSet} cards or questions. This one has ${count}.`, { limit: LIMITS.entriesPerSet });
    await insertEntries(tx, { setId, entries, after: last + 1 });
    await tx.execute(sql`UPDATE study_sets SET updated_at = now() WHERE id = ${setId}`);
  });
}

/** Corrects one card or question. What was answered so far stays with it. Returns its set. */
export async function updateEntry(database, { userId, entryId, entry }) {
  const row = await first(database, sql`UPDATE study_entries e SET kind = ${entry.kind}, content = ${JSON.stringify(entry.content)}::jsonb FROM study_sets s
    WHERE e.id = ${entryId} AND s.id = e.set_id AND s.user_id = ${userId} RETURNING e.set_id`);
  if (!row) throw notFound("card");
  return row.set_id;
}

export async function deleteEntry(database, { userId, entryId }) {
  const row = await first(database, sql`DELETE FROM study_entries e USING study_sets s WHERE e.id = ${entryId} AND s.id = e.set_id AND s.user_id = ${userId} RETURNING e.set_id`);
  if (!row) throw notFound("card");
  return row.set_id;
}

export async function updateSet(database, { userId, setId, changes }) {
  const current = await ownSet(database, { userId, setId });
  if (changes.body !== undefined && current.kind !== "note") throw new StudyError(400, "bad_request", "Only a note has its own text.");
  if (changes.subjectId) await checkSubject(database, { userId, subjectId: changes.subjectId });
  const set = [sql`updated_at = now()`];
  for (const [field, column] of [["title", "title"], ["body", "body"], ["subjectId", "subject_id"]]) if (changes[field] !== undefined) set.push(sql`${sql.identifier(column)} = ${changes[field]}`);
  await database.execute(sql`UPDATE study_sets SET ${sql.join(set, sql`, `)} WHERE id = ${setId} AND user_id = ${userId}`);
}

export async function deleteSet(database, { userId, setId }) {
  if (!await first(database, sql`DELETE FROM study_sets WHERE id = ${setId} AND user_id = ${userId} RETURNING id`)) throw notFound();
}

/** Forgets every answer given for one set: its cards are new again. */
export async function resetSet(database, { userId, setId }) {
  await database.transaction(async (tx) => {
    await ownSet(tx, { userId, setId });
    const own = sql`entry_id IN (SELECT id FROM study_entries WHERE set_id = ${setId})`;
    await tx.execute(sql`DELETE FROM study_answers WHERE user_id = ${userId} AND ${own}`);
    await tx.execute(sql`DELETE FROM study_progress WHERE user_id = ${userId} AND ${own}`);
  });
}

/** Puts one of the person's own study files under a subject, or under none. */
export async function moveMaterial(database, { userId, attachmentId, subjectId }) {
  await database.transaction(async (tx) => {
    const file = await first(tx, sql`SELECT a.id FROM attachments a JOIN conversations c ON c.id = a.conversation_id AND c.mode = 'study' AND c.temporary = false
      WHERE a.id = ${attachmentId} AND a.user_id = ${userId} AND a.kind = 'document'`);
    if (!file) throw notFound("file");
    await checkSubject(tx, { userId, subjectId });
    if (!subjectId) await tx.execute(sql`DELETE FROM study_materials WHERE attachment_id = ${attachmentId} AND user_id = ${userId}`);
    else await tx.execute(sql`INSERT INTO study_materials (attachment_id, user_id, subject_id) VALUES (${attachmentId}, ${userId}, ${subjectId}) ON CONFLICT (attachment_id) DO UPDATE SET subject_id = EXCLUDED.subject_id`);
  });
}

/* -- Answers ------------------------------------------------------------- */

// Locks the entry, so answers to one card are applied one at a time.
async function lockEntry(tx, { userId, entryId }) {
  const entry = await first(tx, sql`SELECT e.id, e.set_id, u.target_date::text AS target_date FROM study_entries e JOIN study_sets s ON s.id = e.set_id
    LEFT JOIN study_subjects u ON u.id = s.subject_id WHERE e.id = ${entryId} AND s.user_id = ${userId} FOR UPDATE OF e`);
  if (!entry) throw notFound("card");
  return entry;
}
const readProgress = async (tx, { userId, entryId }) => progressOf(await first(tx, sql`SELECT ${PROGRESS} FROM study_progress p WHERE p.user_id = ${userId} AND p.entry_id = ${entryId}`) ?? {});

async function outcome(tx, { userId, entry, today, undone }) {
  const progress = await readProgress(tx, { userId, entryId: entry.id });
  return { today, undone, entry: { id: entry.id, setId: entry.set_id, progress: progress ? { step: progress.step, lastCorrect: progress.lastCorrect, answeredOn: progress.answeredOn, dueOn: dueDay(progress, { targetDate: entry.target_date, today }) } : null } };
}
const findAnswer = (tx, { userId, clientEventId }) => first(tx, sql`SELECT id, entry_id, mode, correct, hinted, self_marked, undone_at, previous_step, previous_due_on::text AS previous_due_on,
    previous_answered_on::text AS previous_answered_on, previous_correct FROM study_answers WHERE user_id = ${userId} AND client_event_id = ${clientEventId}`);

/** Saves one answer, once. The same clientEventId again changes nothing and returns the entry as it is now. */
export async function saveAnswer(database, { userId, event, today }) {
  return database.transaction(async (tx) => {
    const entry = await lockEntry(tx, { userId, entryId: event.entryId });
    const before = await readProgress(tx, { userId, entryId: entry.id });
    const saved = await first(tx, sql`INSERT INTO study_answers (user_id, entry_id, client_event_id, mode, correct, hinted, self_marked, answered_on, previous_step, previous_due_on, previous_answered_on, previous_correct)
      VALUES (${userId}, ${entry.id}, ${event.clientEventId}, ${event.mode}, ${event.correct}, ${event.hinted}, ${event.selfMarked}, ${today}, ${before?.step ?? null}, ${before?.dueOn ?? null}, ${before?.answeredOn ?? null}, ${before?.lastCorrect ?? null})
      ON CONFLICT (user_id, client_event_id) DO NOTHING RETURNING id`);
    if (!saved) {
      const earlier = await findAnswer(tx, { userId, clientEventId: event.clientEventId });
      if (earlier.entry_id !== entry.id || earlier.correct !== event.correct || earlier.mode !== event.mode || earlier.hinted !== event.hinted) throw new StudyError(409, "event_reused", "That answer was already saved with something different in it.");
      return outcome(tx, { userId, entry, today, undone: earlier.undone_at !== null });
    }
    const next = afterAnswer(before, event, today);
    await tx.execute(sql`INSERT INTO study_progress (user_id, entry_id, step, due_on, answered_on, last_correct) VALUES (${userId}, ${entry.id}, ${next.step}, ${next.dueOn}, ${next.answeredOn}, ${next.lastCorrect})
      ON CONFLICT (user_id, entry_id) DO UPDATE SET step = EXCLUDED.step, due_on = EXCLUDED.due_on, answered_on = EXCLUDED.answered_on, last_correct = EXCLUDED.last_correct`);
    return outcome(tx, { userId, entry, today, undone: false });
  });
}

/** Takes back one saved answer and puts the entry's progress back as it was. Only an entry's latest answer can be taken back. */
export async function undoAnswer(database, { userId, clientEventId, today }) {
  return database.transaction(async (tx) => {
    const found = await findAnswer(tx, { userId, clientEventId });
    if (!found) throw notFound("answer");
    const entry = await lockEntry(tx, { userId, entryId: found.entry_id });
    // Read again now that the entry is held: another undo may have finished first.
    const answer = await findAnswer(tx, { userId, clientEventId });
    if (answer.undone_at !== null) return outcome(tx, { userId, entry, today, undone: true });
    const latest = await first(tx, sql`SELECT id FROM study_answers WHERE user_id = ${userId} AND entry_id = ${entry.id} AND undone_at IS NULL ORDER BY id DESC LIMIT 1`);
    if (String(latest.id) !== String(answer.id)) throw new StudyError(409, "not_latest", "You've answered this again since, so that answer can't be undone.");
    if (answer.previous_step === null) await tx.execute(sql`DELETE FROM study_progress WHERE user_id = ${userId} AND entry_id = ${entry.id}`);
    else await tx.execute(sql`UPDATE study_progress SET step = ${answer.previous_step}, due_on = ${answer.previous_due_on}, answered_on = ${answer.previous_answered_on}, last_correct = ${answer.previous_correct} WHERE user_id = ${userId} AND entry_id = ${entry.id}`);
    await tx.execute(sql`UPDATE study_answers SET undone_at = now() WHERE id = ${answer.id}`);
    return outcome(tx, { userId, entry, today, undone: true });
  });
}

/* -- The whole account --------------------------------------------------- */

/** Everything stored for the account, for the library's own export and the account data export (src/account/router.js). */
export async function studyForExport(userId, database) {
  const [subjects, sets, entries, answers, materials, profile] = await Promise.all([
    rows(database, sql`SELECT id, name, goal, target_date::text AS target_date, created_at, updated_at FROM study_subjects WHERE user_id = ${userId} ORDER BY created_at, id`),
    rows(database, sql`SELECT id, subject_id, kind, title, body, conversation_id, created_at, updated_at FROM study_sets WHERE user_id = ${userId} ORDER BY created_at, id`),
    rows(database, sql`SELECT e.id, e.set_id, e.kind, e.content, ${PROGRESS} FROM study_entries e JOIN study_sets s ON s.id = e.set_id AND s.user_id = ${userId}
      LEFT JOIN study_progress p ON p.entry_id = e.id AND p.user_id = ${userId} ORDER BY e.set_id, e.position, e.id`),
    rows(database, sql`SELECT entry_id, mode, correct, hinted, self_marked, answered_on::text AS answered_on, created_at, undone_at FROM study_answers WHERE user_id = ${userId} ORDER BY id`),
    rows(database, sql`SELECT attachment_id, subject_id FROM study_materials WHERE user_id = ${userId} ORDER BY attachment_id`),
    loadStudyProfile(database, userId),
  ]);
  const bySet = Map.groupBy(entries, (entry) => entry.set_id);
  return {
    subjects: subjects.map(subjectView),
    sets: sets.map((set) => ({ ...setView(set), ...(set.kind === "note" ? { body: set.body } : {}), entries: (bySet.get(set.id) ?? []).map((entry) => ({ id: entry.id, kind: entry.kind, ...entry.content, progress: progressOf(entry) })) })),
    answers: answers.map((answer) => ({ entryId: answer.entry_id, mode: answer.mode, correct: answer.correct, hinted: answer.hinted, selfMarked: answer.self_marked, answeredOn: answer.answered_on, answeredAt: iso(answer.created_at), undoneAt: iso(answer.undone_at) })),
    files: materials.map((file) => ({ attachmentId: file.attachment_id, subjectId: file.subject_id })),
    learningProfile: profile,
  };
}

/** Removes the library and, unless `keepProfile`, the learning profile. Also run inside account deletion's transaction (src/account/deletion.js). */
export async function deleteStudyData(tx, userId, { keepProfile = false } = {}) {
  await tx.execute(sql`DELETE FROM study_answers WHERE user_id = ${userId}`);
  await tx.execute(sql`DELETE FROM study_progress WHERE user_id = ${userId}`);
  await tx.execute(sql`DELETE FROM study_materials WHERE user_id = ${userId}`);
  await tx.execute(sql`DELETE FROM study_entries USING study_sets s WHERE s.id = study_entries.set_id AND s.user_id = ${userId}`);
  await tx.execute(sql`DELETE FROM study_sets WHERE user_id = ${userId}`);
  await tx.execute(sql`DELETE FROM study_subjects WHERE user_id = ${userId}`);
  if (!keepProfile) await deleteStudyProfile(tx, userId);
}
