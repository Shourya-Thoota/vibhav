// Stage 3: restart-safe replies (src/chat/run-store.js, drizzle/0063). A reply cut off by a deploy or crash is saved with what was written
// (after the content check) and Retry, nothing is generated again, and every usage reservation it took is reconciled exactly once by the
// owner's rules: never sent → released; sent with provider-confirmed usage → settled; sent but unconfirmed → released after the window;
// an image or document allowance → kept when its file was stored, released and refunded when not.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";

const store = await import("../src/chat/run-store.js");
const { finalizeUsage, cancelUsageReservation } = await import("../src/usage/service.js");
const { presentMessages } = await import("../src/chat/repository.js");
const {
  createRun, withRun, noteDelta, noteConversation, noteHold, noteDispatch, noteGeneration, noteArtifact, checkpoint, finishRun,
  recoverInterruptedRuns, reconcileHolds, recentInterruptedRuns, replyOutcomes, conversationTitles, INTERRUPTED_PLACEHOLDER, CONFIRM_WINDOW_MS, FINISHED_GRACE_MS,
} = store;

async function createDatabase(t) {
  const client = new PGlite();
  t.after(() => client.close());
  await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
  return { client, db: drizzle(client) };
}

const USER = "user-runs";
const later = (ms) => new Date(Date.now() + ms);

async function conversation(client, { temporary = false } = {}) {
  const { rows: [row] } = await client.query(`INSERT INTO conversations (user_id, title, model, temporary) VALUES ($1, 'Chat', 'nova', $2) RETURNING id`, [USER, temporary]);
  const { rows: [asked] } = await client.query(`INSERT INTO messages (conversation_id, role, content, created_at) VALUES ($1, 'user', 'Explain tides', now() - interval '1 second') RETURNING id`, [row.id]);
  return { conversationId: row.id, userMessageId: asked.id };
}

/** A run that was writing when its process stopped: checkpointed, then no more heartbeats. */
async function cutOffRun(db, { conversationId = null, userMessageId = null, text = "", temporary = false, turnKey = null } = {}) {
  const { run } = await createRun({ id: randomUUID(), userId: USER, conversationId, turnKey }, db);
  clearInterval(run.timer);
  if (conversationId) noteConversation(run, { conversationId, userMessageId, temporary });
  if (text) noteDelta(run, { text });
  await checkpoint(run);
  await run.writes;
  return run;
}

async function usageRow(client, { model = "nova", reservedTokens = 4000 } = {}) {
  const { rows: [row] } = await client.query(`INSERT INTO usage_events (user_id, model, reserved_tokens) VALUES ($1, $2, $3) RETURNING id`, [USER, model, reservedTokens]);
  return row;
}

const messagesOf = async (client, conversationId) => (await client.query(`SELECT role, content, metadata FROM messages WHERE conversation_id = $1 ORDER BY created_at`, [conversationId])).rows;
const holdOf = async (client, id) => (await client.query(`SELECT * FROM chat_run_holds WHERE usage_event_id = $1`, [id])).rows[0];
const eventOf = async (client, id) => (await client.query(`SELECT * FROM usage_events WHERE id = $1`, [id])).rows[0] ?? null;

function spyBilling(db) {
  const calls = { finalize: [], cancel: [], lookup: [] };
  return {
    calls,
    finalize: async (...args) => { calls.finalize.push(args[0]); return finalizeUsage(...args); },
    cancel: async (...args) => { calls.cancel.push(args[0]); return cancelUsageReservation(...args); },
  };
}

test("recovery saves a cut-off reply's checked text with an interrupted mark, once, and starts nothing again", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId, userMessageId } = await conversation(client);
  const run = await cutOffRun(db, { conversationId, userMessageId, text: "Tides come from the Moon's pull and darn it" });
  const checked = [];
  const checkReply = async (text) => { checked.push(text); return { reply: text.replace("darn it", "****"), verdict: { v: 1, category: "profanity", source: "check" } }; };
  const usageBefore = (await client.query(`SELECT count(*)::int AS n FROM usage_events`)).rows[0].n;

  const recovered = await recoverInterruptedRuns({ now: later(60_000), dbClient: db, checkReply });
  assert.equal(recovered.length, 1);
  assert.deepEqual(checked, ["Tides come from the Moon's pull and darn it"], "the partial text goes through the content check");
  const saved = await messagesOf(client, conversationId);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].role, "assistant");
  assert.equal(saved[1].content, "Tides come from the Moon's pull and ****", "the checked text is what is saved");
  assert.equal(saved[1].metadata.interrupted, true);
  assert.equal(saved[1].metadata.runId, run.id);
  assert.deepEqual(saved[1].metadata.safety, { v: 1, category: "profanity", source: "check" });

  // Recovery again (another worker, the next minute): nothing more.
  assert.deepEqual(await recoverInterruptedRuns({ now: later(120_000), dbClient: db, checkReply }), []);
  assert.equal((await messagesOf(client, conversationId)).length, 2);
  // No automatic restart: no new user message, no new reservation, no provider call.
  assert.equal((await client.query(`SELECT count(*)::int AS n FROM usage_events`)).rows[0].n, usageBefore);
  const [row] = (await client.query(`SELECT state, interrupted_message_id FROM chat_runs WHERE id = $1`, [run.id])).rows;
  assert.equal(row.state, "interrupted");
  assert.ok(row.interrupted_message_id);

  // The page sees it as interrupted (Retry), and the notice lists it.
  const shown = presentMessages([{ id: row.interrupted_message_id, role: "assistant", content: saved[1].content, metadata: saved[1].metadata, createdAt: new Date() }]);
  assert.equal(shown[0].interrupted, true);
  const notices = await recentInterruptedRuns(USER, { now: later(180_000), dbClient: db });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].replyId, run.id);
  assert.equal(notices[0].conversationId, conversationId);
});

test("recovery: placeholder when nothing was written, nothing kept for a temporary chat, no second reply when the turn had saved one", async (t) => {
  const { client, db } = await createDatabase(t);
  const empty = await conversation(client);
  await cutOffRun(db, { ...empty });
  const temporary = await conversation(client, { temporary: true });
  await cutOffRun(db, { ...temporary, text: "half an answer", temporary: true });
  const answered = await conversation(client);
  const run = await cutOffRun(db, { ...answered, text: "The full answer" });
  await client.query(`INSERT INTO messages (conversation_id, role, content) VALUES ($1, 'assistant', 'The full answer')`, [answered.conversationId]);
  // A file the run stored before its end was written: linked to the reply the turn saved.
  const { rows: [file] } = await client.query(`INSERT INTO attachments (user_id, conversation_id, original_name, stored_name, mime_type, kind, size_bytes) VALUES ($1, $2, 'notes.pdf', 'x.pdf', 'application/pdf', 'generated-file', 10) RETURNING id`, [USER, answered.conversationId]);
  await client.query(`UPDATE chat_runs SET attachment_ids = $1::jsonb WHERE id = $2`, [JSON.stringify([file.id]), run.id]);

  const recovered = await recoverInterruptedRuns({ now: later(60_000), dbClient: db, checkReply: async (text) => ({ reply: text, verdict: { v: 1, category: "none", source: "check" } }) });
  assert.equal(recovered.length, 3, "all three runs are marked interrupted");
  const placeholder = await messagesOf(client, empty.conversationId);
  assert.equal(placeholder[1].content, INTERRUPTED_PLACEHOLDER);
  assert.equal(placeholder[1].metadata.safety.source, "app");
  assert.equal((await messagesOf(client, temporary.conversationId)).length, 1, "a temporary chat keeps nothing");
  const kept = await messagesOf(client, answered.conversationId);
  assert.equal(kept.length, 2, "the turn's own saved reply stands; no interrupted copy is added");
  const { rows: [linked] } = await client.query(`SELECT m.content FROM attachments a JOIN messages m ON m.id = a.message_id WHERE a.id = $1`, [file.id]);
  assert.equal(linked.content, "The full answer");
});

test("a running reply that still beats is left alone", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId, userMessageId } = await conversation(client);
  const run = await cutOffRun(db, { conversationId, userMessageId, text: "still writing" });
  assert.deepEqual(await recoverInterruptedRuns({ now: new Date(), dbClient: db }), []);
  await finishRun(run, "completed");
  assert.deepEqual(await recoverInterruptedRuns({ now: later(60_000), dbClient: db }), [], "a finished run is never interrupted");
});

test("turn key: the same send arriving twice finds the first run", async (t) => {
  const { db } = await createDatabase(t);
  const first = await createRun({ id: randomUUID(), userId: USER, turnKey: "turn-abc-123" }, db);
  clearInterval(first.run.timer);
  const second = await createRun({ id: randomUUID(), userId: USER, turnKey: "turn-abc-123" }, db);
  assert.equal(second.duplicate.id, first.run.id);
  assert.equal(second.duplicate.state, "running");
  const other = await createRun({ id: randomUUID(), userId: "someone-else", turnKey: "turn-abc-123" }, db);
  assert.ok(other.run, "keys are per person");
  clearInterval(other.run.timer);
});

test("reconciliation: never sent → released; confirmed → settled once; unconfirmed → kept looking, then released; no lookup → released", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId, userMessageId } = await conversation(client);
  const run = await cutOffRun(db, { conversationId, userMessageId, text: "partial" });
  const notSent = await usageRow(client);
  const confirmed = await usageRow(client);
  const unconfirmed = await usageRow(client);
  const unsupported = await usageRow(client);
  await withRun(run, async () => {
    for (const event of [notSent, confirmed, unconfirmed, unsupported]) await noteHold(event, "nova");
    noteDispatch(confirmed.id, "paid"); noteGeneration(confirmed.id, "gen-confirmed");
    noteDispatch(unconfirmed.id, "paid"); noteGeneration(unconfirmed.id, "gen-pending");
    noteDispatch(unsupported.id, "direct"); noteGeneration(unsupported.id, "chatcmpl-direct");
  });
  await run.writes;
  const at = later(60_000);
  await recoverInterruptedRuns({ now: at, dbClient: db });

  const billing = spyBilling(db);
  const lookups = [];
  const lookupUsage = async ({ provider, generationId }) => {
    lookups.push(generationId);
    if (provider !== "paid") return { unsupported: true };
    return generationId === "gen-confirmed" ? { prompt_tokens: 1200, completion_tokens: 300, cost: 0.0042 } : null;
  };
  const first = await reconcileHolds({ now: at, dbClient: db, ...billing, lookupUsage });
  const outcomes = Object.fromEntries(first.map((entry) => [entry.usageEventId, entry.outcome]));
  assert.equal(outcomes[notSent.id], "released_not_dispatched");
  assert.equal(outcomes[confirmed.id], "settled_confirmed");
  assert.equal(outcomes[unsupported.id], "released_unconfirmed");
  assert.equal(outcomes[unconfirmed.id], undefined, "still within the window: looked for again later");

  assert.equal(await eventOf(client, notSent.id), null, "a hold whose call was never sent is released and removed");
  const settled = await eventOf(client, confirmed.id);
  assert.equal(settled.input_tokens, 1200);
  assert.equal(settled.output_tokens, 300);
  assert.ok(settled.cost_micros > 0, "settled at the provider's confirmed usage");
  assert.equal(settled.reserved_tokens, 0);
  assert.equal(await eventOf(client, unsupported.id), null, "unconfirmable usage is not billed");
  const pending = await holdOf(client, unconfirmed.id);
  assert.equal(pending.outcome, null);
  assert.ok(new Date(pending.next_attempt_at) > at);
  assert.equal((await eventOf(client, unconfirmed.id)).reserved_tokens, 4000, "kept on hold while its usage may still be confirmed");

  // The next pass before its retry time does nothing; nothing is settled twice.
  assert.deepEqual(await reconcileHolds({ now: at, dbClient: db, ...billing, lookupUsage }), []);
  assert.deepEqual(billing.calls.finalize, [confirmed.id]);

  // Past the window with still no confirmed usage: released unbilled.
  const end = new Date(at.getTime() + CONFIRM_WINDOW_MS + 60_000);
  const last = await reconcileHolds({ now: end, dbClient: db, ...billing, lookupUsage });
  assert.deepEqual(last, [{ usageEventId: unconfirmed.id, outcome: "released_unconfirmed" }]);
  assert.equal(await eventOf(client, unconfirmed.id), null);
  const { rows: [done] } = await client.query(`SELECT reconciled_at FROM chat_runs WHERE id = $1`, [run.id]);
  assert.ok(done.reconciled_at, "the run is reconciled once no hold is left open");
  assert.deepEqual(await reconcileHolds({ now: new Date(end.getTime() + 3_600_000), dbClient: db, ...billing, lookupUsage }), []);
  assert.deepEqual(billing.calls.finalize, [confirmed.id], "settled exactly once");
});

test("reconciliation never settles or refunds twice, even with two workers at once", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId, userMessageId } = await conversation(client);
  const run = await cutOffRun(db, { conversationId, userMessageId });
  const confirmed = await usageRow(client);
  const { rows: [doc] } = await client.query(`INSERT INTO usage_events (user_id, model) VALUES ($1, '__document__') RETURNING id`, [USER]);
  const { rows: [debit] } = await client.query(`INSERT INTO credit_ledger (user_id, credits, kind, usage_event_id, external_reference) VALUES ($1, -1, 'generation_reservation', $2, $3) RETURNING id`, [USER, doc.id, `document-credit:${doc.id}`]);
  await withRun(run, async () => {
    await noteHold(confirmed, "nova");
    await noteHold({ id: doc.id, creditReservationId: debit.id }, "__document__");
    noteDispatch(confirmed.id, "paid"); noteGeneration(confirmed.id, "gen-1");
  });
  await run.writes;
  const at = later(60_000);
  await recoverInterruptedRuns({ now: at, dbClient: db });
  const billing = spyBilling(db);
  const lookupUsage = async () => ({ prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 });
  const [a, b] = await Promise.all([
    reconcileHolds({ now: at, dbClient: db, ...billing, lookupUsage }),
    reconcileHolds({ now: at, dbClient: db, ...billing, lookupUsage }),
  ]);
  const all = [...a, ...b];
  assert.equal(all.filter((entry) => entry.usageEventId === confirmed.id).length, 1);
  assert.equal(all.filter((entry) => entry.usageEventId === doc.id).length, 1);
  assert.deepEqual(billing.calls.finalize, [confirmed.id]);
  assert.deepEqual(billing.calls.cancel, [doc.id]);
  // The document was never stored: its allowance is released and its credit refunded, once.
  const refunds = (await client.query(`SELECT credits FROM credit_ledger WHERE kind = 'usage_refund' AND external_reference = $1`, [`refund:${debit.id}`])).rows;
  assert.deepEqual(refunds.map((row) => row.credits), [1]);
  assert.equal(await eventOf(client, doc.id), null);
  // A later pass (or a re-run of the same hold) changes nothing.
  await client.query(`UPDATE chat_run_holds SET next_attempt_at = NULL`);
  assert.deepEqual(await reconcileHolds({ now: later(3_600_000), dbClient: db, ...billing, lookupUsage }), []);
  assert.equal((await client.query(`SELECT count(*)::int AS n FROM credit_ledger WHERE kind = 'usage_refund'`)).rows[0].n, 1);
});

test("an image allowance is kept when its picture was stored, and the file is linked to the interrupted reply", async (t) => {
  const { client, db } = await createDatabase(t);
  const { conversationId, userMessageId } = await conversation(client);
  const { run } = await createRun({ id: randomUUID(), userId: USER, conversationId }, db);
  clearInterval(run.timer);
  noteConversation(run, { conversationId, userMessageId });
  const { rows: [image] } = await client.query(`INSERT INTO usage_events (user_id, model) VALUES ($1, '__image__') RETURNING id`, [USER]);
  const { rows: [second] } = await client.query(`INSERT INTO usage_events (user_id, model) VALUES ($1, '__image__') RETURNING id`, [USER]);
  const { rows: [file] } = await client.query(`INSERT INTO attachments (user_id, conversation_id, original_name, stored_name, mime_type, kind, size_bytes) VALUES ($1, $2, 'vibhavgpt-image.png', 'y.png', 'image/png', 'generated-image', 10) RETURNING *`, [USER, conversationId]);
  await withRun(run, async () => {
    await noteHold(image, "__image__");
    noteArtifact({ id: file.id });
    await noteHold(second, "__image__");
  });
  await checkpoint(run);
  await run.writes;
  const at = later(60_000);
  const [recovered] = await recoverInterruptedRuns({ now: at, dbClient: db });
  const { rows: [linked] } = await client.query(`SELECT message_id FROM attachments WHERE id = $1`, [file.id]);
  assert.equal(linked.message_id, recovered.interruptedMessageId, "the stored picture is kept with the interrupted reply");
  const billing = spyBilling(db);
  const result = Object.fromEntries((await reconcileHolds({ now: at, dbClient: db, ...billing })).map((entry) => [entry.usageEventId, entry.outcome]));
  // One picture was stored for two reservations: one allowance is kept, the other's slot is given back.
  assert.deepEqual([result[image.id], result[second.id]].sort(), ["kept_delivered", "released_not_delivered"]);
  const keptId = result[image.id] === "kept_delivered" ? image.id : second.id;
  const releasedId = keptId === image.id ? second.id : image.id;
  assert.ok(await eventOf(client, keptId));
  assert.equal(await eventOf(client, releasedId), null);
});

test("a finished run's leftover hold is reconciled after the grace period; its settled holds are left as they are", async (t) => {
  const { client, db } = await createDatabase(t);
  const { run } = await createRun({ id: randomUUID(), userId: USER }, db);
  clearInterval(run.timer);
  const settled = await usageRow(client);
  const leftover = await usageRow(client);
  await withRun(run, async () => {
    await noteHold(settled, "nova"); await noteHold(leftover, "nova");
    noteDispatch(settled.id, "paid"); noteDispatch(leftover.id, "paid"); noteGeneration(leftover.id, "gen-late");
  });
  await run.writes;
  await finalizeUsage(settled.id, { prompt_tokens: 5, completion_tokens: 5, cost: 0.0001 }, db, "nova");
  await finishRun(run, "failed");
  const billing = spyBilling(db);
  const lookupUsage = async () => ({ prompt_tokens: 50, completion_tokens: 20, cost: 0.0003 });
  assert.deepEqual(await reconcileHolds({ now: new Date(), dbClient: db, ...billing, lookupUsage }), [], "inside the grace period the normal path is trusted");
  const after = Object.fromEntries((await reconcileHolds({ now: later(FINISHED_GRACE_MS + 60_000), dbClient: db, ...billing, lookupUsage })).map((entry) => [entry.usageEventId, entry.outcome]));
  assert.equal(after[settled.id], "already_settled");
  assert.equal(after[leftover.id], "settled_confirmed");
  assert.deepEqual(billing.calls.finalize, [leftover.id]);
});


test("transient runs never checkpoint or recover search canaries, including failure and interruption", async (t) => {
  const { client, db } = await createDatabase(t);
  for (const outcome of ["failed", "stopped", "interrupted"]) {
    const ids = await conversation(client);
    const run = await cutOffRun(db, { ...ids, text: "pre-search draft" });
    await store.markRunTransient(run);
    noteDelta(run, { text: "BRAVE_SECRET_CANARY_91238" });
    await checkpoint(run);
    if (outcome === "interrupted") {
      await recoverInterruptedRuns({ now: later(60_000), dbClient: db });
    } else {
      await finishRun(run, outcome);
    }
    const rows = await client.query("SELECT row_to_json(r)::text AS data FROM chat_runs r WHERE id=$1", [run.id]);
    const messages = await messagesOf(client, ids.conversationId);
    assert.doesNotMatch(JSON.stringify([rows.rows, messages]), /BRAVE_SECRET_CANARY_91238|pre-search draft/);
    assert.equal(JSON.parse(rows.rows[0].data).partial_text, "");
    // P0 2026-12-15: an interrupted unstored search reply gets the ordinary interrupted line (with Retry), never a "temporary" placeholder.
    if (outcome === "interrupted") assert.equal(messages.at(-1).content, "This reply was interrupted before it could finish.");
  }
});

test("the indicator's answers: how each of this person's replies ended, never someone else's, a running one or a made-up id", async (t) => {
  const { client, db } = await createDatabase(t);
  const chat = await conversation(client);
  const hidden = await conversation(client, { temporary: true });
  const ended = {};
  for (const state of ["completed", "failed", "stopped"]) {
    const run = await cutOffRun(db, { ...chat });
    await finishRun(run, state);
    ended[state] = run.id;
  }
  const running = await cutOffRun(db, { ...chat });
  const cut = await cutOffRun(db, { ...chat });
  await client.query(`UPDATE chat_runs SET state = 'interrupted' WHERE id = $1`, [cut.id]);
  const asked = [...Object.values(ended), running.id, cut.id, randomUUID(), "not-an-id'; --", null];

  const outcomes = new Map((await replyOutcomes(USER, asked, { dbClient: db })).map((row) => [row.replyId, row]));
  assert.deepEqual([...outcomes.values()].map((row) => row.outcome).sort(), ["failed", "ready", "stopped"], "a running, interrupted or unknown reply is left out");
  assert.equal(outcomes.get(ended.completed).outcome, "ready");
  assert.equal(outcomes.get(ended.completed).conversationId, chat.conversationId);
  assert.deepEqual(await replyOutcomes("someone-else", asked, { dbClient: db }), []);
  assert.deepEqual(await replyOutcomes(USER, "nonsense", { dbClient: db }), []);

  const titles = await conversationTitles(USER, [chat.conversationId, hidden.conversationId, null], { dbClient: db });
  assert.deepEqual([...titles], [[chat.conversationId, "Chat"]], "a temporary chat is never named");
  assert.equal((await conversationTitles("someone-else", [chat.conversationId], { dbClient: db })).size, 0);
});
