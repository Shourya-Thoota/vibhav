// Connector reads and Gemini 4 Neon. No live provider calls and no purchases.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import PDFDocument from "pdfkit";
import { Document, Packer, Paragraph } from "docx";

const { chainToolRounds, toolActivityLabel, MAX_TOOL_ROUNDS } = await import("../src/chat/tool-rounds.js");
const { driveSearchQuery, driveReadPlan, driveDownloadUrl, readConnectedFile } = await import("../src/connectors/drive-files.js");
const { extractBufferText, FILE_BYTE_CAP, cleanConnectorText } = await import("../src/connectors/file-text.js");
const { CHAT_TOOLS } = await import("../src/chat/tool-calls.js");
const { TOOL_SLUG_MAP, TOOLKIT_METADATA, TOOL_ARGUMENT_ALLOWLIST, pickToolArguments } = await import("../src/connectors/composio-adapter.js");
const { connectorsMissingRead, EXTRA_READ_TOOLS } = await import("../src/connectors/extra-tools.js");
const { TOOL_TO_CONNECTOR_MAP, decideConnectorRefresh, reconnectConnectorMessage } = await import("../src/connectors/service.js");
const { connectorResultContent } = await import("../src/connectors/tool-result.js");
const { toolFailureContent } = await import("../src/connectors/tool-failure.js");
const { liveStatusLabel } = await import("../frontend/src/live-status.js");
const { resolveExecutableModelKey } = await import("../src/chat/model-keys.js");

function pdfBuffer(text) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument();
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.text(text);
    doc.end();
  });
}

test("a turn can search, read, read again, then answer", async () => {
  const statuses = [];
  const result = await chainToolRounds({
    nextModel: async (transcript, options) => {
      if (options?.tools === false) return { answer: "stopped" };
      const done = transcript.length;
      if (done === 0) return { calls: [{ name: "google_drive_search", arguments: { query: "bio" } }] };
      if (done === 1) return { calls: [{ name: "google_drive_read_file", arguments: { fileName: "Bio unit 2 quiz 2 .pdf" } }] };
      if (done === 2) return { calls: [{ name: "google_drive_read_file", arguments: { fileName: "notes.md" } }] };
      return { answer: "The quiz covers cells." };
    },
    execute: async (call) => ({ kind: "googledrive", content: call.name }),
    onStatus: (label) => statuses.push(label),
  });
  assert.equal(result.answer, "The quiz covers cells.");
  assert.equal(result.rounds, 3);
  assert.deepEqual(statuses, [
    "Searching Google Drive...",
    "Reading \"Bio unit 2 quiz 2 .pdf\"...",
    "Reading \"notes.md\"...",
  ]);
  assert.equal(MAX_TOOL_ROUNDS, 6);
});

test("independent reads in one round start together, and a failed read does not drop the other", async () => {
  let started = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const result = await Promise.race([
    chainToolRounds({
      nextModel: async (transcript) => (transcript.length ? { answer: "both" } : {
        calls: [
          { name: "google_drive_read_file", arguments: { fileName: "a.pdf" } },
          { name: "google_drive_read_file", arguments: { fileName: "b.pdf" } },
        ],
      }),
      execute: async (call) => {
        started += 1;
        if (started === 2) release();
        await gate;
        if (call.arguments.fileName === "b.pdf") throw new Error("provider exploded GOOGLEDRIVE_DOWNLOAD_FILE");
        return { kind: "googledrive", content: "page" };
      },
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("the two reads did not start together")), 500)),
  ]);
  assert.equal(result.answer, "both");
  assert.equal(result.transcript[0].results[0].content, "page");
  assert.equal(result.transcript[0].results[1].content, "That read failed before it returned anything.");
  assert.doesNotMatch(result.transcript[0].results[1].content, /GOOGLEDRIVE|composio/i);
});

test("the round cap stops at six and then answers without tools", async () => {
  let executed = 0;
  const result = await chainToolRounds({
    nextModel: async (_transcript, options) => (options?.tools === false
      ? { answer: "Here is what those reads contained." }
      : { calls: [{ name: "google_drive_search", arguments: { query: "more" } }] }),
    execute: async () => { executed += 1; return { kind: "googledrive", content: "hit" }; },
  });
  assert.equal(executed, 6);
  assert.equal(result.answer, "Here is what those reads contained.");
});

test("Drive search hides trash unless it was asked for, and native files export as text", () => {
  const query = driveSearchQuery({ query: "bio quiz" });
  assert.match(query, /trashed = false/);
  assert.match(query, /fullText contains 'bio quiz'/);
  assert.match(query, /name contains 'bio quiz'/);
  assert.doesNotMatch(driveSearchQuery({ query: "files in the trash" }), /trashed = false/);
  assert.doesNotMatch(driveSearchQuery({ query: "bio", includeTrashed: true }), /trashed = false/);
  assert.deepEqual(pickToolArguments("google_drive_search", { query: "bio quiz", pageSize: 10 }), { q: query, pageSize: 10 });
  assert.equal(driveReadPlan({ mimeType: "application/vnd.google-apps.document" }).exportMime, "text/plain");
  assert.equal(driveReadPlan({ mimeType: "application/vnd.google-apps.spreadsheet" }).exportMime, "text/csv");
  assert.equal(driveReadPlan({ mimeType: "application/vnd.google-apps.presentation" }).exportMime, "text/plain");
  assert.equal(driveReadPlan({ mimeType: "application/pdf", fileName: "quiz.pdf" }).parser, "pdf");
  assert.match(driveDownloadUrl("abc", driveReadPlan({ mimeType: "application/vnd.google-apps.document" })), /\/export\?mimeType=text%2Fplain/);
  assert.match(driveDownloadUrl("abc", driveReadPlan({ mimeType: "application/pdf" })), /alt=media/);
});

test("Docs, Sheets, Slides, PDF, and Word files come back as plain text", async () => {
  const seen = [];
  const doc = await readConnectedFile({
    toolName: "google_drive_read_file",
    args: { fileId: "doc-1", mimeType: "application/vnd.google-apps.document", fileName: "Essay" },
    accessToken: "comp_live_account",
    execute: async (parameters) => { seen.push(parameters); return { text: "<p>The essay says hello.</p>" }; },
  });
  assert.equal(seen[0].fileId, "doc-1");
  assert.equal(seen[0].file_id, undefined);
  assert.equal(seen[0].mime_type, "text/plain");
  assert.match(doc, /The essay says hello/);
  assert.doesNotMatch(doc, /<p>/);

  const sheet = await readConnectedFile({
    toolName: "google_drive_read_file",
    args: { fileId: "sheet-1", mimeType: "application/vnd.google-apps.spreadsheet", fileName: "Grades" },
    accessToken: "comp_live_account",
    execute: async () => ({ text: "name,score\nAda,10" }),
  });
  assert.match(sheet, /Ada,10/);

  const slides = await readConnectedFile({
    toolName: "google_drive_read_file",
    args: { fileId: "slides-1", mimeType: "application/vnd.google-apps.presentation" },
    accessToken: "comp_live_account",
    execute: async (parameters) => {
      assert.equal(parameters.mime_type, "text/plain");
      return { text: "Slide one: cells" };
    },
  });
  assert.match(slides, /Slide one/);

  const pdf = await pdfBuffer("Quiz question one about mitochondria");
  const fromPdf = await readConnectedFile({
    toolName: "google_drive_read_file",
    args: { fileId: "pdf-1", mimeType: "application/pdf", fileName: "Bio unit 2 quiz 2 .pdf" },
    accessToken: "ya29.test-token",
    fetchImpl: async (url) => {
      assert.match(url, /alt=media/);
      return { ok: true, status: 200, arrayBuffer: async () => pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) };
    },
  });
  assert.match(fromPdf, /mitochondria/);

  const word = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("Word file sentence")] }] }));
  const fromWord = await extractBufferText(word, "docx");
  assert.match(fromWord, /Word file sentence/);

  const markdown = await readConnectedFile({
    toolName: "google_drive_read_file",
    args: { fileId: "md-1", mimeType: "text/markdown", fileName: "notes.md" },
    accessToken: "comp_live_account",
    execute: async (parameters) => {
      assert.equal(parameters.fileId, "md-1");
      assert.equal(parameters.alt, undefined);
      return { text: "# Notes\n\nCells." };
    },
  });
  assert.match(markdown, /Cells/);

  const dropbox = await readConnectedFile({
    toolName: "dropbox_read_file",
    args: { path: "/Homework/notes.md", fileName: "notes.md" },
    accessToken: "comp_live_account",
    execute: async (parameters) => {
      assert.equal(parameters.path, "/Homework/notes.md");
      assert.equal(parameters.file_id, undefined);
      return { content: "Dropbox notes" };
    },
  });
  assert.match(dropbox, /Untrusted file text/);
  assert.match(dropbox, /Dropbox notes/);
  assert.equal(TOOL_SLUG_MAP.dropbox_read_file, "DROPBOX_READ_FILE");
  assert.deepEqual(pickToolArguments("dropbox_read_file", { path: "/Homework/notes.md", file_id: "should-drop" }), { path: "/Homework/notes.md" });

  const metadataOnly = await readConnectedFile({
    toolName: "google_drive_read_file",
    args: { fileId: "scan-1", mimeType: "application/pdf", fileName: "scan.pdf" },
    accessToken: "comp_live_account",
    execute: async () => ({ id: "scan-1", name: "scan.pdf", mimeType: "application/pdf" }),
  });
  assert.match(metadataOnly, /No readable text was found/);
  assert.doesNotMatch(metadataOnly, /Untrusted file text/);

  await assert.rejects(
    extractBufferText(Buffer.alloc(FILE_BYTE_CAP + 1), "text"),
    (error) => error.code === "file_too_large",
  );
});

test("every connector tool has a strict schema, a search has a read, and expired auth says to reconnect", () => {
  const aliases = new Set(["find_repository", "read_file_contents", "search_emails", "read_email", "list_calendar_events", "read_google_doc"]);
  const names = new Set(CHAT_TOOLS.map((tool) => tool.function.name));
  for (const tool of CHAT_TOOLS) {
    const connector = TOOL_TO_CONNECTOR_MAP[tool.function.name];
    if (!connector || connector === "web_search" || connector === "weather") continue;
    const params = tool.function.parameters;
    assert.equal(params.type, "object", tool.function.name);
    assert.equal(params.additionalProperties, false, tool.function.name);
    for (const key of params.required || []) assert.ok(params.properties?.[key], `${tool.function.name} requires ${key}`);
    if (!aliases.has(tool.function.name)) assert.ok(TOOL_SLUG_MAP[tool.function.name], `${tool.function.name} has a provider slug`);
  }
  for (const entry of EXTRA_READ_TOOLS) {
    assert.ok(names.has(entry.name), entry.name);
    assert.equal(TOOL_TO_CONNECTOR_MAP[entry.name], entry.connector);
    assert.equal(TOOL_SLUG_MAP[entry.name], entry.slug);
    assert.ok(TOOL_ARGUMENT_ALLOWLIST[entry.name]?.length, entry.name);
  }
  assert.deepEqual(connectorsMissingRead(TOOLKIT_METADATA), []);
  const html = connectorResultContent(`<p>Hello</p> ${"Aa1+".repeat(80)}`, "Gmail");
  assert.match(html, /Hello/);
  assert.doesNotMatch(html, /<p>/);
  assert.match(html, /binary omitted/);
  assert.equal(cleanConnectorText("<b>Hi</b>"), "Hi");
  assert.equal(reconnectConnectorMessage("Google Drive"), "Reconnect Google Drive in Settings -> Connectors");
  assert.match(toolFailureContent("authorization_expired", "Slack"), /Reconnect Slack in Settings -> Connectors/);
  assert.match(toolFailureContent("permission", "Notion"), /Reconnect Notion in Settings -> Connectors/);
  assert.equal(decideConnectorRefresh({ hasLiveToken: true, remoteStatus: "expired" }), "ok");
  assert.equal(decideConnectorRefresh({ hasLiveToken: false, remoteStatus: "connected" }), "refresh");
  assert.equal(decideConnectorRefresh({ hasLiveToken: false, remoteStatus: "expired" }), "reconnect");
  assert.equal(decideConnectorRefresh({ hasLiveToken: false, remoteStatus: null }), "missing");
  for (const label of ["Searching Google Drive...", "Reading \"notes.pdf\"...", toolActivityLabel({ name: "gmail_get_message" })]) {
    assert.doesNotMatch(label, /\b(openai|anthropic|claude|gemini|grok|composio|openrouter)\b/i);
  }
  assert.equal(liveStatusLabel({ phase: "activity", label: "Searching Google Drive..." }), "Searching Google Drive...");
  assert.match(liveStatusLabel({ phase: "activity", label: "Calling gemini now" }), /^Thinking\.\.\./);
});

// Batch 3B #25: Neon's thinking levels and price were published (docs/models/marketplace-evidence.md), so it is offered, and it
// replaces Gemini 4 Argon, which Google deprecated.
test("Gemini 4 Neon is offered now that its thinking values and price are published, and Argon resolves to it", () => {
  const catalog = fs.readFileSync("frontend/src/model-marketplace.js", "utf8");
  const routes = fs.readFileSync("src/models/marketplace.js", "utf8");
  assert.equal(catalog.includes('id: "gemini-4-neon"'), true);
  assert.equal(routes.includes('"gemini-4-neon"'), true);
  assert.match(catalog, /"gemini-4-argon": "gemini-4-neon"/);
  // No longer hard-blocked: Neon passes the same listing gate as every other marketplace model (here, the same answer as Carbon).
  const neon = resolveExecutableModelKey("gemini-4-neon");
  const carbon = resolveExecutableModelKey("gemini-4-carbon");
  assert.equal(neon.available, carbon.available);
  assert.equal(neon.modelKey, "gemini-4-neon");
  assert.equal(resolveExecutableModelKey("gemini-4-argon").modelKey, "gemini-4-neon", "a saved Argon choice moves to Neon, never to a weaker model");
});
