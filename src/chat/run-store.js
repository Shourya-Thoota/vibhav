// Restart-safe replies (Stage 3 of the core AI overhaul, 2026-12-11; drizzle/0063, docs/background-replies.md).
//
// Every streamed reply is a run, kept in chat_runs while it runs: owner, conversation, phase, a checkpoint of the text written so far, the
// files it stored, and a heartbeat from the API process running it. The in-memory registry (live-replies.js) still carries the live events;
// this is what survives the process.
//
// When the process ends mid-reply (a deploy or crash), its runs stop beating. Recovery, on boot and once a minute, marks each such run
// interrupted exactly once (a conditional state change in one transaction with the reply it saves):
//   - the text written so far is saved as the reply, marked interrupted, after the content check every reply gets; the page shows it with
//     Retry. Files the run had already stored are linked to that reply. Nothing is generated again automatically.
//   - every usage reservation the run took is reconciled once, by the owner's rules (2026-12-11):
//       never sent to the provider                → released (nothing to bill);
//       sent, provider confirms its usage          → settled at that usage, under the normal billing rules;
//       sent, usage not confirmed within 24 hours  → released (only confirmed usage is billed);
//       an image or document allowance             → kept when its file was delivered (stored), released and refunded when it was not.
//     A hold is claimed with a conditional update and its outcome is written in the same transaction as the billing change, so a hold is
//     never settled, released or refunded twice, by two workers or two passes.
// Holds a finished run left unsettled (an error path that kept a hold) are reconciled the same way after a grace period.
import { logFailure } from "../security/error-log.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { attachments, chatRunHolds, chatRuns, conversations, messages, usageEvents } from "../db/schema.js";

export const INSTANCE_ID = `${process.env.RAILWAY_REPLICA_ID || "local"}:${process.pid}:${randomUUID().slice(0, 8)}`;
export const HEARTBEAT_MS = 5_000;
// A run whose heartbeat is older than this is not running anywhere.
export const STALE_AFTER_MS = 45_000;
export const RECOVERY_INTERVAL_MS = 60_000;
// A finished run's leftover holds wait this long (the normal paths settle within seconds).
export const FINISHED_GRACE_MS = 10 * 60_000;
// How long a sent call's usage is looked for before its hold is released unbilled.
export const CONFIRM_WINDOW_MS = 24 * 60 * 60_000;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000];
const CLAIM_LEASE_MS = 2 * 60_000;
const MAX_PARTIAL_CHARS = 200_000;
export const INTERRUPTED_PLACEHOLDER = "This reply was interrupted before it could finish.";

const scope = new AsyncLocalStorage();
/** The run this code is part of, if any. */
export const currentRun = () => scope.getStore() ?? null;
/** Runs fn as part of run (a reservation, provider call or stored file inside it is recorded against the run). */
export const withRun = (run, fn) => (run ? scope.run(run, fn) : fn());

const log = (event, details = {}) => console.info(JSON.stringify({ event, ...details }));

/**
 * Starts recording a run. `id` is the live reply's id. With a turnKey (one per send from the page), a second request for the same send finds
 * the first instead of starting another: { duplicate: { id, state, conversationId } }.
 */
export async function createRun({ id, userId, conversationId = null, mode = "chat", turnKey = null }, dbClient = db) {
  const key = typeof turnKey === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(turnKey) ? turnKey : null;
  const inserted = await dbClient.insert(chatRuns).values({ id, userId, conversationId, mode, turnKey: key, instanceId: INSTANCE_ID })
    .onConflictDoNothing().returning({ id: chatRuns.id });
  if (!inserted.length && key) {
    const [existing] = await dbClient.select({ id: chatRuns.id, state: chatRuns.state, conversationId: chatRuns.conversationId }).from(chatRuns)
      .where(and(eq(chatRuns.userId, userId), eq(chatRuns.turnKey, key))).limit(1);
    if (existing) return { duplicate: existing };
  }
  const run = {
    id, userId, dbClient, partial: "", dirty: false, phase: "preparing", conversationId, userMessageId: null, temporary: false,
    attachmentIds: new Set(), finished: false, writes: Promise.resolve(),
  };
  run.timer = setInterval(() => void checkpoint(run), HEARTBEAT_MS);
  run.timer.unref?.();
  return { run };
}

// Writes are chained per run, so a checkpoint never overtakes the final state.
function enqueue(run, write) {
  run.writes = run.writes.then(write).catch((error) => logFailure("chat_run_write_failed", error, {}, "warn"));
  return run.writes;
}

/** The reply's text as the page sees it: deltas append; a reset or withdraw starts it again. */
export function noteDelta(run, delta) {
  if (!run || !delta || run.transient) return;
  if (delta.reset || delta.withdraw) run.partial = "";
  if (typeof delta.text === "string") run.partial = (run.partial + delta.text).slice(0, MAX_PARTIAL_CHARS);
  run.dirty = true;
}
export function notePhase(run, phase) { if (run && !run.transient && typeof phase === "string") { run.phase = phase.slice(0, 40); run.dirty = true; } }
export function noteConversation(run, { conversationId, userMessageId, temporary } = {}) {
  if (!run) return;
  if (typeof conversationId === "string") run.conversationId = conversationId;
  if (typeof userMessageId === "string") run.userMessageId = userMessageId;
  if (temporary === true) run.temporary = true;
  run.dirty = true;
  void checkpoint(run);
}

export function checkpoint(run) {
  if (!run || run.finished) return Promise.resolve();
  const values = { heartbeatAt: new Date() };
  if (run.dirty) {
    Object.assign(values, { partialText: run.partial, phase: run.phase, conversationId: run.conversationId, userMessageId: run.userMessageId, attachmentIds: [...run.attachmentIds] });
    run.dirty = false;
  }
  return enqueue(run, () => run.dbClient.update(chatRuns).set(values).where(and(eq(chatRuns.id, run.id), eq(chatRuns.state, "running"))));
}

/** Establish the boundary durably before any external search is made. */
export async function markRunTransient(run) {
  if (!run) return;
  run.transient = true;
  run.partial = "";
  run.phase = "transient";
  run.dirty = false;
  // Wait for already queued checkpoints, then clear the durable checkpoint.
  // Do not use enqueue: failure must prevent retrieval, not be swallowed.
  await run.writes;
  const marked = await run.dbClient.update(chatRuns).set({ partialText: "", phase: "transient", heartbeatAt: new Date() })
    .where(and(eq(chatRuns.id, run.id), eq(chatRuns.state, "running"))).returning({ id: chatRuns.id });
  if (marked.length !== 1) throw new Error("Unable to establish transient run boundary.");
}

/** The run's end, as the route saw it. A completed reply was saved by the turn itself; nothing is saved here. */
export async function finishRun(run, state) {
  if (!run || run.finished) return;
  clearInterval(run.timer);
  const final = { state, finishedAt: new Date(), heartbeatAt: new Date(), phase: run.phase, partialText: state === "completed" || run.transient ? "" : run.partial, attachmentIds: [...run.attachmentIds], conversationId: run.conversationId, userMessageId: run.userMessageId };
  run.finished = true;
  await enqueue(run, () => run.dbClient.update(chatRuns).set(final).where(and(eq(chatRuns.id, run.id), eq(chatRuns.state, "running"))));
}

// ---- What a run spends, recorded as it happens (called from usage/service.js, chat/providers.js and generation/service.js) ----------------

/** A usage reservation taken inside a run. Awaited, so a crash right after reserving still leaves it on record. */
export async function noteHold(event, model) {
  const run = currentRun();
  if (!run || !event?.id) return;
  try {
    await run.dbClient.insert(chatRunHolds).values({ usageEventId: event.id, runId: run.id, userId: run.userId, model: String(model ?? "unknown"), creditReservationId: event.creditReservationId ?? null }).onConflictDoNothing();
  } catch (error) { logFailure("chat_run_hold_record_failed", error, {}, "warn"); }
}

/** The provider call for this reservation is being sent now. */
export function noteDispatch(usageEventId, provider) {
  const run = currentRun();
  if (!run || !usageEventId) return;
  void enqueue(run, () => run.dbClient.update(chatRunHolds).set({ dispatchedAt: new Date(), provider: String(provider ?? "") || null })
    .where(and(eq(chatRunHolds.usageEventId, usageEventId), isNull(chatRunHolds.dispatchedAt))));
}

/** The provider's id for that call, from its first chunk or its response: how its usage is looked up later. */
export function noteGeneration(usageEventId, generationId) {
  const run = currentRun();
  if (!run || !usageEventId || typeof generationId !== "string" || !generationId || generationId.length > 200) return;
  void enqueue(run, () => run.dbClient.update(chatRunHolds).set({ generationId })
    .where(and(eq(chatRunHolds.usageEventId, usageEventId), isNull(chatRunHolds.generationId))));
}

/** A file stored by the run (a generated document or picture): kept and linked to the reply even if the run is interrupted. */
export function noteArtifact(record) {
  const run = currentRun();
  if (!run || !record?.id) return;
  run.attachmentIds.add(record.id);
  run.dirty = true;
  void checkpoint(run);
}

// ---- Recovery --------------------------------------------------------------------------------------------------------------------------

/**
 * Marks runs that stopped beating as interrupted and saves each one's reply. `checkReply(text, run)` applies the content rules
 * (output-safety.js enforceReplyPolicy) and returns { reply, verdict }. Returns the runs it interrupted.
 */
export async function recoverInterruptedRuns({ now = new Date(), dbClient = db, checkReply, staleAfterMs = STALE_AFTER_MS } = {}) {
  const cutoff = new Date(now.getTime() - staleAfterMs);
  const stale = await dbClient.select().from(chatRuns).where(and(eq(chatRuns.state, "running"), lt(chatRuns.heartbeatAt, cutoff))).limit(100);
  const recovered = [];
  for (const candidate of stale) {
    try {
      // The content check runs before the transaction (it may call the classifier); the claim inside decides whether anything is saved.
      const text = candidate.phase !== "transient" && candidate.partialText?.trim() ? candidate.partialText : "";
      const checked = text && checkReply ? await checkReply(text, candidate) : { reply: text, verdict: null };
      const saved = await dbClient.transaction(async (tx) => {
        const [claimed] = await tx.update(chatRuns).set({ state: "interrupted", finishedAt: now })
          .where(and(eq(chatRuns.id, candidate.id), eq(chatRuns.state, "running"), lt(chatRuns.heartbeatAt, cutoff))).returning();
        if (!claimed) return null;
        const messageId = await saveInterruptedReply(tx, claimed, checked, now);
        if (messageId) await tx.update(chatRuns).set({ interruptedMessageId: messageId }).where(eq(chatRuns.id, claimed.id));
        return { ...claimed, interruptedMessageId: messageId };
      });
      if (saved) {
        recovered.push(saved);
        log("chat_run_interrupted", { runId: saved.id, savedReply: Boolean(saved.interruptedMessageId), partialChars: (candidate.partialText ?? "").length, files: (candidate.attachmentIds ?? []).length });
      }
    } catch (error) { logFailure("chat_run_recovery_failed", error, {}, "warn"); }
  }
  return recovered;
}

async function saveInterruptedReply(tx, run, checked, now) {
  if (!run.conversationId) return null;
  const [conversation] = await tx.select({ id: conversations.id, temporary: conversations.temporary }).from(conversations)
    .where(and(eq(conversations.id, run.conversationId), eq(conversations.userId, run.userId))).limit(1);
  // A temporary chat keeps nothing to come back to; a deleted conversation has nowhere to put it.
  if (!conversation || conversation.temporary) return null;
  const files = Array.isArray(run.attachmentIds) ? run.attachmentIds.filter((id) => typeof id === "string") : [];
  const linkFiles = (messageId) => files.length
    ? tx.update(attachments).set({ messageId, conversationId: run.conversationId, updatedAt: now })
      .where(and(inArray(attachments.id, files), eq(attachments.userId, run.userId), isNull(attachments.messageId)))
    : null;
  // The turn saved its reply before the process stopped (a file was still being stored, or the run's end was not written): that reply
  // stands. Its files are linked to it; no second reply is added.
  const [answered] = await tx.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.conversationId, run.conversationId), eq(messages.role, "assistant"), gte(messages.createdAt, run.startedAt)))
    .orderBy(desc(messages.createdAt)).limit(1);
  if (answered) { await linkFiles(answered.id); return null; }
  const partial = checked?.reply?.trim() ? checked.reply : "";
  const content = partial || INTERRUPTED_PLACEHOLDER;
  // The checked text carries its verdict; the placeholder is VibhavGPT's own sentence. Model text saved without a verdict (checks off) has
  // none, so the read path checks it before it is shown if checks are turned on.
  const safety = partial ? checked?.verdict ?? null : { v: 1, category: "none", source: "app" };
  const metadata = { interrupted: true, runId: run.id, ...(safety ? { safety } : {}) };
  const [message] = await tx.insert(messages).values({ conversationId: run.conversationId, role: "assistant", content, metadata, createdAt: now }).returning({ id: messages.id });
  await tx.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, run.conversationId));
  await linkFiles(message.id);
  return message.id;
}

// ---- Reconciliation --------------------------------------------------------------------------------------------------------------------

const isAllowance = (model) => model === "__image__" || model === "__document__";

/**
 * Reconciles the holds of interrupted runs (and those finished runs left behind) that are due. Billing is injected so tests can drive it:
 *   finalize(eventId, usage, executor, model, { userId }), cancel(eventId, creditReservationId, executor, options),
 *   lookupUsage({ provider, generationId }) -> { prompt_tokens, completion_tokens, cost? } | null.
 */
export async function reconcileHolds({ now = new Date(), dbClient = db, finalize, cancel, lookupUsage, limit = 100 } = {}) {
  const graceCutoff = new Date(now.getTime() - FINISHED_GRACE_MS);
  const due = await dbClient.select({ hold: chatRunHolds, run: chatRuns }).from(chatRunHolds)
    .innerJoin(chatRuns, eq(chatRuns.id, chatRunHolds.runId))
    .where(and(
      isNull(chatRunHolds.outcome),
      or(isNull(chatRunHolds.nextAttemptAt), lte(chatRunHolds.nextAttemptAt, now)),
      or(eq(chatRuns.state, "interrupted"), and(ne(chatRuns.state, "running"), lt(chatRuns.finishedAt, graceCutoff))),
    ))
    .limit(limit);
  const results = [];
  for (const { hold, run } of due) {
    try {
      const outcome = await reconcileHold(hold, run, { now, dbClient, finalize, cancel, lookupUsage });
      if (outcome) results.push({ usageEventId: hold.usageEventId, outcome });
    } catch (error) { logFailure("chat_run_reconcile_failed", error, {}, "warn"); }
  }
  // A run is reconciled when none of its holds is left open.
  const runIds = [...new Set(due.map(({ run }) => run.id))];
  if (runIds.length) {
    await dbClient.update(chatRuns).set({ reconciledAt: now })
      .where(and(inArray(chatRuns.id, runIds), isNull(chatRuns.reconciledAt), sql`not exists (select 1 from chat_run_holds h where h.run_id = ${chatRuns.id} and h.outcome is null)`));
  }
  return results;
}

async function reconcileHold(hold, run, { now, dbClient, finalize, cancel, lookupUsage }) {
  // Claim: one worker, one pass. The lease makes a crashed worker's claim lapse instead of sticking.
  const [claimed] = await dbClient.update(chatRunHolds)
    .set({ attempts: sql`${chatRunHolds.attempts} + 1`, nextAttemptAt: new Date(now.getTime() + CLAIM_LEASE_MS) })
    .where(and(eq(chatRunHolds.usageEventId, hold.usageEventId), isNull(chatRunHolds.outcome), or(isNull(chatRunHolds.nextAttemptAt), lte(chatRunHolds.nextAttemptAt, now))))
    .returning();
  if (!claimed) return null;
  const resolve = (tx, outcome, detail = {}) => tx.update(chatRunHolds).set({ outcome, outcomeDetail: detail, resolvedAt: now, nextAttemptAt: null })
    .where(and(eq(chatRunHolds.usageEventId, hold.usageEventId), isNull(chatRunHolds.outcome))).returning({ id: chatRunHolds.usageEventId })
    .then((rows) => { if (!rows.length) throw Object.assign(new Error("hold already resolved"), { code: "hold-already-resolved" }); });
  const [event] = await dbClient.select().from(usageEvents).where(eq(usageEvents.id, hold.usageEventId)).limit(1);

  if (isAllowance(claimed.model)) {
    // An image or document is billed when it was delivered. Only an interrupted run is judged here; a finished run settled its own.
    if (!event || run.state !== "interrupted") return finish(dbClient, resolve, "already_settled");
    const kind = claimed.model === "__document__" ? "generated-file" : "generated-image";
    const files = Array.isArray(run.attachmentIds) ? run.attachmentIds.filter((id) => typeof id === "string") : [];
    const delivered = files.length
      ? (await dbClient.select({ id: attachments.id }).from(attachments).where(and(inArray(attachments.id, files), eq(attachments.userId, run.userId), eq(attachments.kind, kind)))).length
      : 0;
    // As many of this kind's reservations are kept as files of that kind were stored, oldest first.
    const earlier = await dbClient.select({ id: chatRunHolds.usageEventId }).from(chatRunHolds)
      .where(and(eq(chatRunHolds.runId, run.id), eq(chatRunHolds.model, claimed.model), or(
        lt(chatRunHolds.reservedAt, claimed.reservedAt),
        // Two reserved in the same instant: ordered by id, so exactly as many are kept as were delivered.
        and(eq(chatRunHolds.reservedAt, claimed.reservedAt), lt(chatRunHolds.usageEventId, claimed.usageEventId)),
      ))).then((rows) => rows.length);
    if (earlier < delivered) return finish(dbClient, resolve, "kept_delivered");
    return dbClient.transaction(async (tx) => {
      await resolve(tx, "released_not_delivered");
      await cancel(claimed.usageEventId, claimed.creditReservationId, tx, { confirmedZeroUsage: true });
      // An allowance row counts toward the plan whatever its token columns say: one that was not delivered is removed.
      await tx.delete(usageEvents).where(and(eq(usageEvents.id, claimed.usageEventId), inArray(usageEvents.model, ["__image__", "__document__"])));
      return "released_not_delivered";
    });
  }

  // A token hold: settled already by the normal path (finalized, or released and removed)?
  if (!event || event.reservedTokens === 0 || event.costMicros > 0) return finish(dbClient, resolve, "already_settled");
  if (!claimed.dispatchedAt) {
    return dbClient.transaction(async (tx) => {
      await resolve(tx, "released_not_dispatched");
      await cancel(claimed.usageEventId, claimed.creditReservationId, tx, { confirmedZeroUsage: true });
      return "released_not_dispatched";
    });
  }
  const usage = claimed.generationId && lookupUsage ? await lookupUsage({ provider: claimed.provider, generationId: claimed.generationId }).catch(() => null) : null;
  if (usage && [usage.prompt_tokens, usage.completion_tokens].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    return dbClient.transaction(async (tx) => {
      await resolve(tx, "settled_confirmed", { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, ...(Number.isFinite(usage.cost) ? { cost: usage.cost } : {}) });
      await finalize(claimed.usageEventId, usage, tx, claimed.model, { userId: run.userId });
      return "settled_confirmed";
    });
  }
  // Not confirmed (yet). Keep looking while the window is open and there is an id to look up; then release unbilled.
  const since = run.finishedAt ?? run.heartbeatAt ?? claimed.reservedAt;
  // A provider that cannot be asked afterwards (usage?.unsupported) has nothing more to give: released now rather than in a day.
  const windowOpen = claimed.generationId && !usage?.unsupported && now.getTime() - new Date(since).getTime() < CONFIRM_WINDOW_MS;
  if (windowOpen) {
    const delay = RETRY_DELAYS_MS[Math.min(claimed.attempts - 1, RETRY_DELAYS_MS.length - 1)];
    await dbClient.update(chatRunHolds).set({ nextAttemptAt: new Date(now.getTime() + delay) }).where(and(eq(chatRunHolds.usageEventId, claimed.usageEventId), isNull(chatRunHolds.outcome)));
    return null;
  }
  return dbClient.transaction(async (tx) => {
    await resolve(tx, "released_unconfirmed", { generationId: Boolean(claimed.generationId), lookup: usage?.unsupported ? "unsupported" : "unconfirmed", attempts: claimed.attempts });
    await cancel(claimed.usageEventId, claimed.creditReservationId, tx, { confirmedZeroUsage: true });
    return "released_unconfirmed";
  });
}

function finish(dbClient, resolve, outcome) {
  return dbClient.transaction(async (tx) => { await resolve(tx, outcome); return outcome; });
}

// ---- The background pass ---------------------------------------------------------------------------------------------------------------

let recoveryTimer = null;
/** Runs recovery and reconciliation now and then every minute. Returns a stop function. */
export function startRunRecovery(options) {
  const pass = async () => {
    try {
      await recoverInterruptedRuns(options);
      await reconcileHolds(options);
    } catch (error) { logFailure("chat_run_recovery_pass_failed", error, {}, "warn"); }
  };
  void pass();
  recoveryTimer = setInterval(pass, RECOVERY_INTERVAL_MS);
  recoveryTimer.unref?.();
  return () => { clearInterval(recoveryTimer); recoveryTimer = null; };
}

/** This person's replies interrupted in the last hour that they have not opened since, for the page's notice. */
export async function recentInterruptedRuns(userId, { now = new Date(), dbClient = db } = {}) {
  return dbClient.select({ replyId: chatRuns.id, conversationId: chatRuns.conversationId, mode: chatRuns.mode, interruptedAt: chatRuns.finishedAt })
    .from(chatRuns)
    .where(and(eq(chatRuns.userId, userId), eq(chatRuns.state, "interrupted"), sql`${chatRuns.interruptedMessageId} is not null`, sql`${chatRuns.finishedAt} > ${new Date(now.getTime() - 60 * 60_000)}`))
    .limit(10);
}

const REPLY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOMES = { completed: "ready", failed: "failed", stopped: "stopped" };

/**
 * How replies the page was following ended, as recorded: "ready", "failed" or "stopped". Only this person's own replies are answered; an
 * id that is someone else's, unknown or still running is left out, and an interrupted one has its own notice (recentInterruptedRuns).
 */
export async function replyOutcomes(userId, replyIds, { dbClient = db } = {}) {
  const ids = [...new Set((Array.isArray(replyIds) ? replyIds : []).filter((id) => typeof id === "string" && REPLY_ID.test(id)))].slice(0, 10);
  if (!ids.length) return [];
  const rows = await dbClient.select({ replyId: chatRuns.id, conversationId: chatRuns.conversationId, mode: chatRuns.mode, state: chatRuns.state })
    .from(chatRuns)
    .where(and(eq(chatRuns.userId, userId), inArray(chatRuns.id, ids), inArray(chatRuns.state, Object.keys(OUTCOMES))));
  return rows.map(({ state, ...row }) => ({ ...row, outcome: OUTCOMES[state] }));
}

/** The titles of this person's own saved conversations, by id. Temporary chats are left out: they are never listed anywhere. */
export async function conversationTitles(userId, conversationIds, { dbClient = db } = {}) {
  const ids = [...new Set((conversationIds ?? []).filter((id) => typeof id === "string" && REPLY_ID.test(id)))].slice(0, 20);
  if (!ids.length) return new Map();
  const rows = await dbClient.select({ id: conversations.id, title: conversations.title })
    .from(conversations)
    .where(and(eq(conversations.userId, userId), inArray(conversations.id, ids), eq(conversations.temporary, false)));
  return new Map(rows.map((row) => [row.id, row.title]));
}
