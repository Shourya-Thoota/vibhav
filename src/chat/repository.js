import { isTransientSearch, rejectTransientPersistence, TRANSIENT_HISTORY } from "./transient-context.js";
import { canonicalModelKey, TOKEN_MODEL_NAMES } from "../../frontend/src/token-quotas.js";
import { splitQuotedMessage } from "../../frontend/src/quote-model.js";
import { isNull, and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { KEY_FACT_PATTERN } from "./context-window.js";
import { db } from "../db/client.js";
import { attachments, conversations, messages } from "../db/schema.js";
import { reconcileBuildReply } from "../build/artifacts.js";
import { checkStoredReplies, storedReplyView } from "./output-safety.js";
import { config } from "../config.js";
import { loadPreferences } from "../profile/preferences.js";
import { removeFiles } from "../uploads/service.js";
import { appendStudyNote } from "./study-results.js";
import { normalizeModelKey, safeNonVesperAssistantModelKeys, safeNonVesperConversationModelKeys, vesperModelKeys } from "./model-keys.js";
import { LOCAL_ANSWER_HISTORY } from "../location/local-answers.js";

const wholeSeconds = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function messageActivityMetadata(metadata) {
  return {
    sources: Array.isArray(metadata?.sources) ? metadata.sources : [],
    activitySummary: Array.isArray(metadata?.activitySummary) ? metadata.activitySummary : [],
    thoughtSeconds: wholeSeconds(metadata?.thoughtSeconds),
  };
}

// The product that wrote a reply is kept with it, so a reloaded conversation
// labels each reply by its own model, not by whichever one is selected now.
// Only known keys are stored: the chat models and the image tier.
const REPLY_MODEL_KEYS = new Set([...Object.keys(TOKEN_MODEL_NAMES), "image"]);
export function replyModelKey(value) {
  // No recorded model means no label (2026-11-26): an empty or missing value used to reach canonicalModelKey, whose default is Lumen, so
  // every reply saved before models were recorded was shown as Lumen's whatever had written it.
  if (typeof value !== "string" || !value.trim()) return null;
  const key = canonicalModelKey(value.trim().toLowerCase());
  return REPLY_MODEL_KEYS.has(key) ? key : null;
}

// How an image reply's prompt was built (generation/image-handoff.js): its
// context source, two lengths and a hash, never the prompt. Anything else is
// refused rather than stored.
const IMAGE_CONTEXT_SOURCES = new Set(["rewrite", "handoff", "none"]);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
export function imageContextMetadata(value) {
  if (value == null) return null;
  const { source, requestChars, promptChars, promptSha256 } = value;
  if (!IMAGE_CONTEXT_SOURCES.has(source) || !isCount(requestChars) || !isCount(promptChars) || typeof promptSha256 !== "string" || !/^[0-9a-f]{64}$/.test(promptSha256)) {
    throw new TypeError("Invalid image context.");
  }
  return { source, requestChars, promptChars, promptSha256 };
}

// Only these fields are stored with a reply. The model's thinking text is
// shown live and never saved; how long it thought is the one thing kept.
export function assistantMessageMetadata({ sources = [], activitySummary = [], thoughtSeconds = null, imagePrompt = "", imageContext = null, model = null, safety = null, localAnswer = false, transientSearch = false } = {}) {
  const prompt = String(imagePrompt ?? "").trim().slice(0, 1500);
  const context = imageContextMetadata(imageContext);
  const replyModel = replyModelKey(model);
  return {
    ...(replyModel ? { model: replyModel } : {}),
    ...(prompt ? { imagePrompt: prompt } : {}),
    ...(context ? { imageContext: context } : {}),
    ...(sources.length ? { sources } : {}),
    ...(activitySummary.length ? { activitySummary } : {}),
    ...(wholeSeconds(thoughtSeconds) !== null ? { thoughtSeconds } : {}),
    // The content-safety verdict for this reply's stored text (src/chat/output-safety.js), so it is not checked again on every read.
    ...(safety && typeof safety === "object" ? { safety: { v: safety.v, category: safety.category, source: safety.source } } : {}),
    // Answered on VibhavGPT's servers from the saved location (src/location/local-answers.js): never given to a model as history.
    ...(localAnswer === true ? { localAnswer: true } : {}),
    // A web-searched answer that could not be stored (transient-context.js): its row holds no text, only this mark.
    ...(transientSearch === true ? { transientSearch: true } : {}),
  };
}

// A conversation as a model receives it: a locally answered reply (above) stands in as a fixed line, so the saved place it names never
// reaches a model. The person still sees the reply itself (loadConversationPage reads the stored rows).
const forModel = (row) => (row.role === "assistant" && row.metadata?.localAnswer === true ? { ...row, content: LOCAL_ANSWER_HISTORY }
  : row.role === "assistant" && row.metadata?.transientSearch === true ? { ...row, content: TRANSIENT_HISTORY } : row);

// A conversation's messages in one total order, newest first: by time, then
// a reply after the message it answers (older exchanges were saved with one
// shared timestamp), then by id, so rows that tie on both still sort the same
// way every time. Context and visible history use the same order.
const ROLE_RANK = sql`case when ${messages.role} = 'assistant' then 1 else 0 end`;
const NEWEST_FIRST = [desc(messages.createdAt), sql`${ROLE_RANK} desc`, desc(messages.id)];
const MESSAGE_COLUMNS = { id: messages.id, role: messages.role, content: messages.content, createdAt: messages.createdAt, metadata: messages.metadata };
// A picture's version and how it was made (chat/router.js generateImageFollowUp), read as two small fields: a document's stored plan
// (generation_meta.documentPlan) is never loaded with the history.
const ATTACHMENT_COLUMNS = { id: attachments.id, messageId: attachments.messageId, originalName: attachments.originalName, mimeType: attachments.mimeType, kind: attachments.kind, sizeBytes: attachments.sizeBytes, parentAttachmentId: attachments.parentAttachmentId, imageVersion: sql`${attachments.generationMeta}->>'version'`, imageOperation: sql`${attachments.generationMeta}->>'operation'`, deliverable: sql`${attachments.generationMeta}->>'deliverable'` };

// Every history page holds this many messages.
export const HISTORY_PAGE_SIZE = 80;

export class InvalidCursorError extends Error {
  constructor() {
    super("Invalid cursor.");
    this.name = "InvalidCursorError";
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Checks whether a conversation has ever used Vulcan, either currently or in any
// prior assistant reply, scoped strictly to the conversation owner.
// An existence check that never loads message content.
export async function hasHistoricalVesperUse(userId, conversationId) {
  if (!conversationId || !userId || typeof conversationId !== "string" || !UUID_PATTERN.test(conversationId)) return false;
  try {
    const vesperKeys = vesperModelKeys();
    const safeAssistantKeys = safeNonVesperAssistantModelKeys();
    const safeConversationKeys = safeNonVesperConversationModelKeys();
    const [match] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          eq(conversations.userId, userId),
          or(
            inArray(sql`btrim(lower(${conversations.model}), E' \t\r\n')`, vesperKeys),
            sql`coalesce(btrim(lower(${conversations.model}), E' \t\r\n'), '') not in (${sql.join(safeConversationKeys.map((k) => sql`${k}`), sql`, `)})`,
            sql`exists (
              select 1 from ${messages}
              where ${messages.conversationId} = ${conversations.id}
                and btrim(lower(${messages.metadata}->>'model'), E' \t\r\n') in (${sql.join(vesperKeys.map((k) => sql`${k}`), sql`, `)})
            )`,
            sql`exists (
              select 1 from ${messages}
              where ${messages.conversationId} = ${conversations.id}
                and ${messages.role} = 'assistant'
                and coalesce(btrim(lower(${messages.metadata}->>'model'), E' \t\r\n'), '') not in (${sql.join(safeAssistantKeys.map((k) => sql`${k}`), sql`, `)})
            )`
          )
        )
      )
      .limit(1);
    return Boolean(match);
  } catch {
    return true;
  }
}

// Whether a conversation has positively used Vulcan: its own model, or the model recorded on any of its messages, is Vulcan (vesper or an
// alias). Unlike hasHistoricalVesperUse, a missing or unrecognised label is not counted: that broader check protects a chat (it switches
// features off, where a false positive costs little), while this one decides the Vulcan lock (a refused switch or send, where a false
// positive would lock an ordinary conversation for good). It does not catch errors: each caller adds .catch(() => true), so an unreadable
// history is treated as Vulcan's and the lock fails closed. Scoped to the owner; never loads message content.
export async function hasDefiniteVesperUse(userId, conversationId) {
  if (!conversationId || !userId || typeof conversationId !== "string" || !UUID_PATTERN.test(conversationId)) return false;
  const vesperKeys = vesperModelKeys();
  const safeAssistantKeys = safeNonVesperAssistantModelKeys();
  // Evidence that Vulcan really received this conversation: a message (either role) recorded as Vulcan's. Every message sent to Vulcan has
  // been recorded so since 2026-10-27. Choosing Vulcan in the picker only saves the conversation's model, and that alone never locks: the
  // person may not have sent anything. For older history, the conversation's model being Vulcan still locks when it has a reply that is
  // not recorded as another model's, since that reply may be Vulcan's.
  const [match] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.userId, userId),
        or(
          sql`exists (
            select 1 from ${messages}
            where ${messages.conversationId} = ${conversations.id}
              and btrim(lower(${messages.metadata}->>'model'), E' \t\r\n') in (${sql.join(vesperKeys.map((k) => sql`${k}`), sql`, `)})
          )`,
          and(
            inArray(sql`btrim(lower(${conversations.model}), E' \t\r\n')`, vesperKeys),
            sql`exists (
              select 1 from ${messages}
              where ${messages.conversationId} = ${conversations.id}
                and ${messages.role} = 'assistant'
                and coalesce(btrim(lower(${messages.metadata}->>'model'), E' \t\r\n'), '') not in (${sql.join(safeAssistantKeys.map((k) => sql`${k}`), sql`, `)})
            )`,
          ),
        )
      )
    )
    .limit(1);
  return Boolean(match);
}

async function ownedConversation(userId, conversationId) {
  const [conversation] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
    .limit(1);
  if (!conversation) return null;
  conversation.model = canonicalModelKey(conversation.model);
  return conversation;
}

// Turns stored rows into the messages the client and the model see. Raw
// metadata never leaves here; only these fields are surfaced.
export function presentMessages(rows, attachmentRows = [], { matureContent = false } = {}) {
  // A reply's file: a document's figures are stored on the same reply as the document, and the document is the reply's file. A reply that
  // made several documents (a packet and its separate answer key) also lists them all, in the order they were made, as `files`.
  const byMessage = new Map();
  const filesByMessage = new Map();
  // The packet before its key, whatever order the rows come in.
  const rank = (row) => (row.kind === "generated-file" ? (row.deliverable && row.deliverable !== "main" ? 1 : 0) : 2);
  attachmentRows = [...attachmentRows].sort((a, b) => rank(a) - rank(b));
  for (const row of attachmentRows) {
    if (row.kind === "generated-file") filesByMessage.set(row.messageId, [...(filesByMessage.get(row.messageId) ?? []), { id: row.id, name: row.originalName, mimeType: row.mimeType, kind: row.kind, sizeBytes: row.sizeBytes, downloadUrl: `/api/uploads/${row.id}/download` }]);
    if (byMessage.get(row.messageId)?.kind === "generated-file") continue;
    const version = Number.parseInt(row.imageVersion ?? "", 10);
    byMessage.set(row.messageId, {
      id: row.id,
      name: row.originalName,
      mimeType: row.mimeType,
      kind: row.kind,
      sizeBytes: row.sizeBytes,
      downloadUrl: `/api/uploads/${row.id}/download`,
      previewUrl: row.kind === "generated-image" ? `/api/uploads/${row.id}/preview` : null,
      ...(row.kind === "generated-image" && row.parentAttachmentId && Number.isInteger(version) ? { parentAttachmentId: row.parentAttachmentId, generationMeta: { version, operation: row.imageOperation ?? null } } : {}),
    });
  }
  return rows.map(({ metadata, ...message }) => {
    // Surfaced as a plain array so the client renders a reloaded answer's
    // citations exactly the way it renders a freshly streamed one.
    const persisted = messageActivityMetadata(metadata);
    return {
      ...message,
      // A Build reply still at its "saving" placeholder after the save could have finished was never saved (the version and its final reply
      // commit together): shown, and given to the model, as not saved rather than as saving forever.
      // Assistant replies only (never the person's own messages), as stored rows are presented: an old reply is shown under today's content
      // rules for this reader from its stored verdict, or withheld until it has one (src/chat/output-safety.js); the stored row is not rewritten.
      ...(message.role === "assistant" ? { content: config.contentSafetyEnforcement ? storedReplyView(reconcileBuildReply(message.content, message.createdAt), metadata, { matureContent }).content : reconcileBuildReply(message.content, message.createdAt) } : {}),
      attachment: byMessage.get(message.id) ?? null,
      ...((filesByMessage.get(message.id)?.length ?? 0) > 1 ? { files: filesByMessage.get(message.id) } : {}),
      sources: persisted.sources,
      // This is deliberately a small, server-generated activity record, never
      // private reasoning. Keeping it with the message makes the disclosure
      // available after a reload just like sources.
      activitySummary: persisted.activitySummary,
      ...(message.role === "assistant" && metadata?.actionId ? { pendingAction: { id: metadata.actionId, status: "loading" } } : {}),
      thoughtSeconds: persisted.thoughtSeconds,
      // What the learner did with this reply's flashcards or quiz
      // (study-results.js), for the model's context.
      studyResults: Array.isArray(metadata?.studyResults) ? metadata.studyResults.filter((note) => typeof note === "string") : [],
      // The prompt a generated image was made from, for the model's context.
      imagePrompt: typeof metadata?.imagePrompt === "string" ? metadata.imagePrompt : "",
      // Of how that prompt was built, only where its context came from.
      ...(IMAGE_CONTEXT_SOURCES.has(metadata?.imageContext?.source) ? { imageContext: { source: metadata.imageContext.source } } : {}),
      // The model that wrote a reply, or null: user messages, voice lines and
      // replies saved before models were recorded carry none.
      model: message.role === "assistant" ? replyModelKey(metadata?.model) : null,
      // A message sent with "Ask VibhavGPT": its leading "> " lines are a quote from the conversation (data), not a blockquote the person typed.
      ...(message.role === "user" && metadata?.quote === true ? { quoted: true } : {}),
      // A reply a deploy or crash cut off (run-store.js): what was written before it stopped. The page offers Retry.
      ...(message.role === "assistant" && metadata?.interrupted === true ? { interrupted: true } : {}),
      // A web-searched answer that was not stored: the page shows it while it still has it, and a quiet note after that.
      ...(message.role === "assistant" && metadata?.transientSearch === true ? { transientSearch: true } : {}),
    };
  });
}

// The conversation with its newest 80 messages: what the model's context is
// built from (the chat, document and voice routes, and ownership checks).
// Visible history pages through every message with loadConversationPage.
export async function loadConversation(userId, conversationId) {
  const conversation = await ownedConversation(userId, conversationId);
  if (!conversation) return null;

  // Bound provider context without accidentally preserving only the beginning
  // of a long conversation: take the newest rows, then restore chronological order.
  const recentHistory = await db
    .select(MESSAGE_COLUMNS)
    .from(messages)
    .where(eq(messages.conversationId, conversation.id))
    .orderBy(...NEWEST_FIRST)
    .limit(80);
  const attachmentRows = await db
    .select(ATTACHMENT_COLUMNS)
    .from(attachments)
    .where(eq(attachments.conversationId, conversation.id));

  // Older than the newest 80: only what the person said that later turns must keep honouring (corrections, preferences, standing
  // instructions), at most 30 of them, looked for in the 400 messages just before the window. Bounded, owner-scoped, and read fresh each time.
  let earlierKeyMessages = [];
  if (recentHistory.length === 80) {
    const oldest = recentHistory[0];
    const older = await db
      .select(MESSAGE_COLUMNS)
      .from(messages)
      .where(and(eq(messages.conversationId, conversation.id), eq(messages.role, "user"), lt(messages.createdAt, oldest.createdAt)))
      .orderBy(...NEWEST_FIRST)
      .limit(400);
    earlierKeyMessages = older
      .filter((row) => typeof row.content === "string" && KEY_FACT_PATTERN.test(row.content))
      .slice(0, 30)
      .reverse()
      .map((row) => ({ id: row.id, role: "user", content: row.content }));
  }

  return { conversation, history: presentMessages(recentHistory.reverse().map(forModel), attachmentRows), earlierKeyMessages };
}

// One page of visible history: the newest messages, or with "before" (the id
// of the oldest message the client has) the ones just before it. Keyset, not
// offset, so messages added meanwhile never shift a page. The cursor is looked
// up inside this conversation and its position compared in SQL, so a client
// never supplies a time and can't reach another conversation through it.
export async function loadConversationPage(userId, conversationId, { before = null } = {}) {
  const conversation = await ownedConversation(userId, conversationId);
  if (!conversation) return null;

  let olderThanCursor;
  if (before !== null) {
    const [cursor] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, before), eq(messages.conversationId, conversation.id)))
      .limit(1);
    if (!cursor) throw new InvalidCursorError();
    olderThanCursor = sql`(${messages.createdAt}, ${ROLE_RANK}, ${messages.id}) < (
      select anchor.created_at, case when anchor.role = 'assistant' then 1 else 0 end, anchor.id
      from messages anchor where anchor.id = ${before} and anchor.conversation_id = ${conversation.id}
    )`;
  }

  // One extra row says whether anything older remains.
  const rows = await db
    .select(MESSAGE_COLUMNS)
    .from(messages)
    .where(and(eq(messages.conversationId, conversation.id), olderThanCursor))
    .orderBy(...NEWEST_FIRST)
    .limit(HISTORY_PAGE_SIZE + 1);
  const hasMore = rows.length > HISTORY_PAGE_SIZE;
  const page = rows.slice(0, HISTORY_PAGE_SIZE).reverse();
  const attachmentRows = page.length
    ? await db
      .select(ATTACHMENT_COLUMNS)
      .from(attachments)
      .where(and(eq(attachments.conversationId, conversation.id), inArray(attachments.messageId, page.map((message) => message.id))))
    : [];
  const matureContent = (await loadPreferences(userId).catch(() => null))?.matureContent === true;
  // Older replies with no current verdict are checked here, a few per read (never every reply on the page at once), and the verdict is kept
  // in the message's metadata only. Those not checked yet are withheld in this response and checked on a later read.
  if (config.contentSafetyEnforcement) {
    const verdicts = await checkStoredReplies(page, {
      userId,
      save: (id, safety) => db.update(messages).set({ metadata: sql`coalesce(${messages.metadata}, '{}'::jsonb) || ${JSON.stringify({ safety })}::jsonb` }).where(and(eq(messages.id, id), eq(messages.conversationId, conversation.id))),
    }).catch(() => new Map());
    for (const row of page) if (verdicts.has(row.id)) row.metadata = { ...(row.metadata ?? {}), safety: verdicts.get(row.id) };
  }
  const history = presentMessages(page, attachmentRows, { matureContent });
  return { conversation, history, hasMore, nextCursor: hasMore ? history[0].id : null };
}

// Temporary chats last 24 hours. Swept for one owner whenever their chat list is read, a bounded batch at a time, through the normal
// delete so their files go too. They never held memory, so nothing else needs cleaning up.
export const TEMPORARY_CHAT_HOURS = 24;
export async function purgeExpiredTemporaryConversations(userId) {
  const expired = await db.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.userId, userId), eq(conversations.temporary, true), lt(conversations.createdAt, new Date(Date.now() - TEMPORARY_CHAT_HOURS * 3_600_000))))
    .limit(25);
  for (const row of expired) await deleteConversation(userId, row.id);
  return expired.length;
}

export async function listConversations(userId) {
  const rows = await db
    .select({
      id: conversations.id,
      title: conversations.title,
      model: conversations.model,
      mode: conversations.mode,
      groupId: conversations.groupId,
      createdAt: conversations.createdAt,
      updatedAt: conversations.updatedAt,
    })
    .from(conversations)
    // Temporary chats are never listed.
    .where(and(eq(conversations.userId, userId), eq(conversations.archived, false), eq(conversations.temporary, false)))
    .orderBy(desc(conversations.updatedAt))
    // Room for chats filed in projects and folders, which stay visible in
    // the sidebar however old they are.
    .limit(300);
  return rows.map((row) => ({ ...row, model: canonicalModelKey(row.model) }));
}

export async function renameConversation(userId, conversationId, title) {
  const name = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 120) return null;
  const [updated] = await db
    .update(conversations)
    .set({ title: name, updatedAt: new Date() })
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
    .returning({
      id: conversations.id,
      title: conversations.title,
      model: conversations.model,
      createdAt: conversations.createdAt,
      updatedAt: conversations.updatedAt,
    });
  return updated ?? undefined;
}

// Model selection is part of a conversation's durable state, not only a
// client preference. Saving it separately means a user can switch models
// before sending the next message and still see the same model after reload.
export async function setConversationModel(userId, conversationId, model) {
  model = canonicalModelKey(model);
  const [updated] = await db
    .update(conversations)
    .set({ model, updatedAt: new Date() })
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
    .returning({
      id: conversations.id,
      title: conversations.title,
      model: conversations.model,
      createdAt: conversations.createdAt,
      updatedAt: conversations.updatedAt,
    });
  return updated ?? undefined;
}

// Deleting a chat deletes its uploaded and generated files too. The rows go
// with the conversation (cascade); the stored bytes are removed here, after
// the delete commits, so a failed delete never loses a file.
export async function deleteConversation(userId, conversationId) {
  const files = await db
    .select({ storedName: attachments.storedName })
    .from(attachments)
    .where(and(eq(attachments.conversationId, conversationId), eq(attachments.userId, userId)));
  const deleted = await db
    .delete(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
    .returning({ id: conversations.id });
  if (deleted.length && files.length) await removeFiles(files);
  return deleted.length > 0;
}

export function makeTitle(content) {
  const compact = content.replace(/\s+/g, " ").trim();
  return compact.length > 60 ? `${compact.slice(0, 57)}...` : compact;
}

// A message sent with "Ask VibhavGPT" (quoted: true) is titled by the question after its quote. A blockquote the person typed is titled
// like any other message.
const titleFor = (content, quoted) => makeTitle(quoted ? splitQuotedMessage(content).text || content : content);

// The stored marks of a user message: Vesper's model key, and "quote" for a message sent with "Ask VibhavGPT", whose quoted lines are
// data (src/chat/quote.js). Only messages that carry the mark are treated as quoting the conversation.
const userMessageMetadata = ({ isVesper, quoted }) => {
  const metadata = { ...(isVesper ? { model: "vesper" } : {}), ...(quoted ? { quote: true } : {}) };
  return Object.keys(metadata).length ? { metadata } : {};
};

// The user's message, saved as soon as a chat request is accepted, before any
// reply is made. A reply that fails or is interrupted then never takes the
// message with it. A first message creates its conversation here. A retry of
// the conversation's last message, still unanswered, reuses that message
// instead of adding it again.
export async function saveUserMessage({ userId, conversationId, modelKey, content, mode, temporary = false, quoted = false }) {
  const isVesper = normalizeModelKey(modelKey) === "vesper";
  modelKey = canonicalModelKey(modelKey);
  return db.transaction(async (tx) => {
    let id = conversationId;
    if (!id) {
      const [created] = await tx
        .insert(conversations)
        .values({ userId, title: titleFor(content, quoted), model: modelKey, ...(mode ? { mode } : {}), ...(temporary ? { temporary: true } : {}) })
        .returning({ id: conversations.id });
      id = created.id;
    } else {
      const [last] = await tx
        .select({ id: messages.id, role: messages.role, content: messages.content, metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.conversationId, id))
        .orderBy(desc(messages.createdAt), sql`case when ${messages.role} = 'assistant' then 0 else 1 end`)
        .limit(1);
      if (last?.role === "user" && last.content === content) {
        const nextMetadata = (last.metadata && typeof last.metadata === "object") ? { ...last.metadata } : {};
        delete nextMetadata.replyStatus;
        delete nextMetadata.requestId;
        const existingIsVesper = typeof nextMetadata.model === "string" && normalizeModelKey(nextMetadata.model) === "vesper";
        if (existingIsVesper || isVesper) {
          nextMetadata.model = "vesper";
        }
        await tx.update(messages).set({ metadata: nextMetadata }).where(eq(messages.id, last.id));
        return { conversationId: id, messageId: last.id, reused: true };
      }
    }
    const [saved] = await tx
      .insert(messages)
      .values({
        conversationId: id,
        role: "user",
        content,
        createdAt: new Date(),
        ...userMessageMetadata({ isVesper, quoted }),
      })
      .returning({ id: messages.id });
    return { conversationId: id, messageId: saved.id, reused: false };
  });
}

// Marks a saved user message whose reply never arrived: "failed" or
// "interrupted" (the user left), with the request's reference id. The message
// itself is kept. A message that was answered after all (a step after the
// reply was saved failed) is left alone.
// Keeps a study result (study-results.js) with one of the user's own replies.
// Returns false when the reply is not theirs, or is not a reply.
export async function recordStudyResult(userId, conversationId, messageId, note) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: messages.id, metadata: messages.metadata })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(eq(messages.id, messageId), eq(messages.conversationId, conversationId), eq(messages.role, "assistant"), eq(conversations.userId, userId)))
      .limit(1);
    if (!row) return false;
    await tx.update(messages).set({ metadata: appendStudyNote(row.metadata, note) }).where(eq(messages.id, row.id));
    return true;
  });
}

export async function markReplyMissing(messageId, replyStatus, requestId) {
  await db.update(messages)
    .set({
      metadata: sql`coalesce(${messages.metadata}, '{}'::jsonb) || jsonb_build_object('replyStatus', ${replyStatus}::text, 'requestId', ${requestId}::text)`,
    })
    .where(and(eq(messages.id, messageId), sql`not exists (
      select 1 from messages answer
      where answer.conversation_id = messages.conversation_id and answer.role = 'assistant' and answer.created_at > messages.created_at
    )`));
}

// Saves a finished exchange. With userMessageId, the user's message was
// already saved by saveUserMessage: only the reply is added (and the
// message's missing-reply mark cleared). Without it, both are saved together.
// The reply records replyModel, which is the conversation's model unless the
// reply came from elsewhere (an image, or a document, which records none).
// The success message and all its generated attachments become visible in one commit.
async function linkOutputs(tx, outputs, userId, conversationId, messageId) {
  for (const file of outputs) {
    if (!file?.id || !file.sizeBytes || !file.storedName) throw new Error("Missing stored output.");
    const [row] = await tx.update(attachments).set({conversationId, messageId, updatedAt: new Date()})
      .where(and(eq(attachments.id, file.id), eq(attachments.userId, userId),
        eq(attachments.storedName, file.storedName), eq(attachments.kind, file.kind),
        eq(attachments.sizeBytes, file.sizeBytes), eq(attachments.mimeType, file.mimeType),
        isNull(attachments.messageId), file.conversationId ? eq(attachments.conversationId, conversationId) : isNull(attachments.conversationId)))
      .returning({id: attachments.id});
    if (!row) throw Object.assign(new Error("The generated file could not be attached to this reply."), {status:502, code:"artifact-link-failed"});
  }
}

export async function saveExchange({ outputs = [], actionId, userId, conversationId, modelKey, userContent, reply, attachmentIds = [], mode, sources = [], activitySummary = [], thoughtSeconds = null, userMessageId = null, imagePrompt = "", imageContext = null, replyModel = modelKey, temporary = false, safety = null, quoted = false, localAnswer = false }) {
  const transientSearch = isTransientSearch();
  if (transientSearch) {
    // The person's question is saved as written; the answer, written from search results, is not (no storage rights). It reaches the
    // page that asked, live, and nothing else of it is kept.
    if (outputs.length || actionId) rejectTransientPersistence();
    reply = "";
    sources = [];
    activitySummary = [];
    thoughtSeconds = null;
    imagePrompt = "";
    imageContext = null;
    safety = { v: 1, category: "none", source: "app" };
  } else if (sources.length && config.searchProvider === "brave" && !config.braveSearchStorage) {
    throw Object.assign(new Error("Web-grounded responses cannot be saved."), { status: 422, code: "research_storage_unavailable" });
  }
  modelKey = canonicalModelKey(modelKey);
  return db.transaction(async (tx) => {
    let id = conversationId;

    if (!id) {
      const [created] = await tx
        .insert(conversations)
        .values({
          userId,
          title: titleFor(userContent, quoted),
          model: modelKey,
          // Set mode only on creation. Existing conversations retain their
          // mode even if a client sends a different workspace flag.
          ...(mode ? { mode } : {}),
          ...(temporary ? { temporary: true } : {}),
        })
        .returning({ id: conversations.id });
      id = created.id;
    } else {
      const update = tx
        .update(conversations)
        .set({ model: modelKey, title: sql`case when ${conversations.mode} = 'study' and ${conversations.title} = 'Study session' then ${titleFor(userContent, quoted)} else ${conversations.title} end`, updatedAt: new Date() })
        .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
      if (outputs.length) {
        const [owned] = await update.returning({ id: conversations.id });
        if (!owned) throw Object.assign(new Error("Conversation not found."), { status: 404 });
      } else await update;
    }

    // PostgreSQL's now() is stable for a whole transaction. Assigning a tiny
    // explicit offset keeps each exchange sortable for both the UI and prompt
    // history, rather than relying on arbitrary order for equal timestamps.
    const userCreatedAt = new Date();
    const assistantCreatedAt = new Date(userCreatedAt.getTime() + 1);
    const assistantMetadata = assistantMessageMetadata({ sources, activitySummary, thoughtSeconds, imagePrompt, imageContext, model: replyModel, safety, localAnswer, transientSearch });
    if (actionId) assistantMetadata.actionId = actionId;
    // Sources ride along in the assistant row's metadata so a reloaded
    // conversation can still show what an answer was grounded in. They
    // were previously returned on the live response only, which meant
    // every citation vanished the moment the page was refreshed.
    const assistantRow = { conversationId: id, role: "assistant", content: reply, createdAt: assistantCreatedAt, ...(Object.keys(assistantMetadata).length ? { metadata: assistantMetadata } : {}) };
    let saved;
    if (userMessageId) {
      const [userRow] = await tx
        .update(messages)
        .set({
          metadata: sql`coalesce(${messages.metadata}, '{}'::jsonb) - 'replyStatus' - 'requestId'`,
        })
        .where(and(eq(messages.id, userMessageId), eq(messages.conversationId, id)))
        .returning({ id: messages.id, role: messages.role, content: messages.content });
      if (!userRow) throw new Error("The message being answered is no longer in this conversation.");
      const [assistant] = await tx.insert(messages).values(assistantRow).returning({ id: messages.id, role: messages.role, content: messages.content });
      saved = [userRow, assistant];
    } else {
      const isVesper = normalizeModelKey(modelKey) === "vesper";
      saved = await tx
        .insert(messages)
        .values([
          {
            conversationId: id,
            role: "user",
            content: userContent,
            createdAt: userCreatedAt,
            ...userMessageMetadata({ isVesper, quoted }),
          },
          assistantRow,
        ])
        .returning({ id: messages.id, role: messages.role, content: messages.content });
    }

    if (attachmentIds.length) {
      await tx
        .update(attachments)
        .set({ conversationId: id, messageId: saved[0].id, updatedAt: new Date() })
        .where(and(eq(attachments.userId, userId), eq(attachments.id, attachmentIds[0])));

      // Drizzle's lightweight query builder does not offer a portable UUID
      // array predicate in this project version, so update the remaining ids
      // individually inside the same transaction.
      for (const attachmentId of attachmentIds.slice(1)) {
        await tx
          .update(attachments)
          .set({ conversationId: id, messageId: saved[0].id, updatedAt: new Date() })
          .where(and(eq(attachments.userId, userId), eq(attachments.id, attachmentId)));
      }
    }

    await linkOutputs(tx, outputs, userId, id, saved[1].id);
    return { conversationId: id, messages: saved };
  });
}

// Appends a Comet voice call's transcript to the same thread the call was
// started from (creating one, exactly like a first text message would, when
// none was open yet). Each speech segment becomes its own message in
// chronological order, tagged `metadata.source: "voice"`, rather than being
// squashed into a single user/assistant pair — a call can be a real
// back-and-forth, and the thread should read that way.
export async function saveVoiceTranscript({ userId, conversationId, modelKey, segments }) {
  const cleaned = (segments ?? [])
    .map((segment) => ({ role: segment.role === "comet" ? "assistant" : "user", content: String(segment.text ?? "").trim() }))
    .filter((segment) => segment.content);
  if (!cleaned.length) return null;

  return db.transaction(async (tx) => {
    let id = conversationId;
    if (!id) {
      const firstUserLine = cleaned.find((segment) => segment.role === "user");
      const [created] = await tx
        .insert(conversations)
        .values({ userId, title: firstUserLine ? makeTitle(firstUserLine.content) : "Voice call with Comet", model: modelKey })
        .returning({ id: conversations.id });
      id = created.id;
    } else {
      await tx.update(conversations).set({ updatedAt: new Date() }).where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
    }

    // Same stable-ordering trick as saveExchange: one transaction shares a
    // single now(), so give each row its own tiny explicit offset.
    const base = Date.now();
    const rows = cleaned.map((segment, index) => ({
      conversationId: id,
      role: segment.role,
      content: segment.content,
      metadata: { source: "voice" },
      createdAt: new Date(base + index),
    }));
    const saved = await tx.insert(messages).values(rows).returning({ id: messages.id, role: messages.role, content: messages.content });
    return { conversationId: id, messages: saved };
  });
}

// A single request that produces multiple results (for example several image
// variations) should read as one user turn, not a repeated one. Callers save
// the user turn once with saveExchange, then add each further assistant
// reply here.
export async function addAssistantReply({ outputs = [], userId, conversationId, reply, sources = [], modelKey = null }) {
  rejectTransientPersistence();
  if (sources.length && config.searchProvider === "brave" && !config.braveSearchStorage) {
    throw Object.assign(new Error("Web-grounded responses cannot be saved."), { status: 422, code: "research_storage_unavailable" });
  }
  return db.transaction(async tx => {
    const [saved] = await tx
      .update(conversations)
      .set({ updatedAt: new Date() })
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
      .returning({ id: conversations.id });
    if (!saved) throw Object.assign(new Error("Conversation not found."), { status: 404 });
    const metadata = assistantMessageMetadata({ model: modelKey, sources });
    const [message] = await tx
      .insert(messages)
      .values({ conversationId, role: "assistant", content: reply, ...(Object.keys(metadata).length ? { metadata } : {}) })
      .returning({ id: messages.id, role: messages.role, content: messages.content });
    await linkOutputs(tx, outputs, userId, conversationId, message.id);
    return { conversationId, messages: [message] };
  });
}
