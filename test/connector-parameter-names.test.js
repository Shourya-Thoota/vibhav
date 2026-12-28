process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
/**
 * Chat-tool argument names vs the provider's own (2026-11-26). Each chat tool below names an argument differently from the action it runs;
 * the names on the right are the provider's published input schemas. Without these renames the provider receives no value for a required
 * field (read_email answered 400 in a live check for exactly this reason). Doubles only: an in-memory database and a recording provider
 * double. No network, no real account.
 *   find_repository   { query }                 -> GITHUB_SEARCH_CODE            { q }
 *   read_google_doc   { documentId }            -> GOOGLEDOCS_GET_DOCUMENT_BY_ID { id }
 *   read_file_contents{ repo: "owner/name" }    -> GITHUB_GET_REPOSITORY_CONTENT { owner, repo }
 *   stage_commit_edit { repo: "owner/name" }    -> GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS { owner, repo }
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

// Synthetic mappings exercise dormant payload handling only. Real restrictions
// are tested independently for every schema in connector-restricted-writes.
const policyUrl = new URL("../src/connectors/write-policy.js", import.meta.url).href;
const realPolicy = await import(policyUrl);
mock.module(policyUrl, { namedExports: {
  mappedWrite: (id, name) => realPolicy.mappedWrite(id, name) || ["stage_commit_edit"].includes(name),
} });

const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } },
});
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (_req, res) => res.status(401).end(), loadOptionalSession: (_req, _res, next) => next() },
});
const adapterHref = new URL("../src/connectors/composio-adapter.js", import.meta.url).href;
const adapter = await import(adapterHref);
const provider = { calls: [], respond: async () => ({ data: { ok: true } }) };
mock.module(adapterHref, {
  namedExports: {
    ...Object.fromEntries(Object.entries(adapter).filter(([name]) => name !== "executeComposioTool")),
    executeComposioTool: async (args) => { provider.calls.push({ toolSlug: args.toolSlug, parameters: args.parameters }); return provider.respond(args); },
  },
});
const { connectUserConnector } = await import("../src/connectors/service.js");
const router = await import("../src/chat/router.js");
const { pickToolArguments, TOOL_SLUG_MAP } = adapter;

let n = 0;
async function userWith(connectors) {
  const userId = `param-user-${++n}`;
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [userId]);
  for (const id of connectors) await connectUserConnector(userId, id, { accessToken: `tok_${id}_test`, scopes: [], metadata: { accountId: `acct_${id}_${userId}` } });
  return userId;
}
// What the provider receives: the router's slug and arguments, through the same argument picking the live adapter applies.
const sent = (call) => ({ action: TOOL_SLUG_MAP[call.toolSlug], arguments: pickToolArguments(call.toolSlug, call.parameters) });

test("find_repository: the search reaches GITHUB_SEARCH_CODE as q", async () => {
  const userId = await userWith(["github"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: { total_count: 1, items: [{ name: "a.js", path: "src/a.js" }] } });
  const out = await router.executeToolCall({ name: "find_repository", arguments: { query: "vibhavgpt" } }, "find vibhavgpt", { userId });
  assert.equal(out.kind, "github");
  assert.deepEqual(sent(provider.calls[0]), { action: "GITHUB_SEARCH_CODE", arguments: { q: "vibhavgpt" } });
  assert.deepEqual(pickToolArguments("github_search_code", { q: "own", query: "other", per_page: 5, extra: "x" }), { q: "own", per_page: 5 }, "q wins; unknown names dropped");
  assert.deepEqual(pickToolArguments("github_search_code", { query: "  " }), {}, "a blank search is not invented into one");
});

test("read_google_doc: the document id reaches GOOGLEDOCS_GET_DOCUMENT_BY_ID as id", async () => {
  const userId = await userWith(["googledocs"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: { documentId: "doc-1", title: "T", body: { content: [] } } });
  const out = await router.executeToolCall({ name: "read_google_doc", arguments: { documentId: "doc-1" } }, "read the doc", { userId });
  assert.equal(out.kind, "googledocs");
  assert.deepEqual(sent(provider.calls[0]), { action: "GOOGLEDOCS_GET_DOCUMENT_BY_ID", arguments: { id: "doc-1" } });
  assert.deepEqual(pickToolArguments("google_docs_get_document", { id: "doc-2", documentId: "doc-3" }), { id: "doc-2" }, "the provider's own name wins");
});

test("read_file_contents: repo given as owner/name reaches the GitHub action as owner and repo", async () => {
  const userId = await userWith(["github"]);
  provider.calls.length = 0;
  provider.respond = async () => ({ data: { name: "README.md", path: "README.md", content: "SGVsbG8=" } });
  const out = await router.executeToolCall({ name: "read_file_contents", arguments: { repo: "octo/app", path: "README.md" } }, "read the readme", { userId });
  assert.equal(out.kind, "github");
  assert.deepEqual(sent(provider.calls[0]), { action: "GITHUB_GET_REPOSITORY_CONTENT", arguments: { owner: "octo", repo: "app", path: "README.md" } });
  assert.deepEqual(pickToolArguments("github_get_file", { owner: "a", repo: "b", path: "p" }), { owner: "a", repo: "b", path: "p" }, "separate fields are kept as they are");
  assert.deepEqual(pickToolArguments("github_get_file", { owner: "a", repo: "x/y", path: "p" }), { owner: "a", repo: "x/y", path: "p" }, "an explicit owner is never overridden");
  assert.deepEqual(pickToolArguments("github_get_file", { repo: "app.git/../x", path: "p" }), { repo: "app.git/../x", path: "p" }, "a value that is not owner/name is not split");
});

test("stage_commit_edit: the approved payload is dispatched with owner and repo separately, and only the provider's fields", async () => {
  // The card and its hash are unchanged (the model's arguments); only the dispatch is mapped, at the adapter.
  assert.deepEqual(
    pickToolArguments("stage_commit_edit", { repo: "octo/app", branch: "feature", path: "a.txt", content: "hello", message: "Add a", note: "dropped" }),
    { owner: "octo", repo: "app", path: "a.txt", message: "Add a", content: "hello", branch: "feature" },
  );
  assert.equal(TOOL_SLUG_MAP.stage_commit_edit, "GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS");
  // The card's branch fields (createBranch, baseBranch: test/stage-commit-branch.test.js) are never sent as commit arguments.
  assert.deepEqual(
    pickToolArguments("stage_commit_edit", { owner: "octo", repo: "app", branch: "feature", path: "a.txt", content: "hello", message: "Add a", createBranch: true, baseBranch: "main" }),
    { owner: "octo", repo: "app", path: "a.txt", message: "Add a", content: "hello", branch: "feature" },
  );
  const userId = await userWith(["github"]);
  provider.calls.length = 0;
  // The card reads the branch first (the only provider call before approval); the branch exists here.
  provider.respond = async ({ toolSlug, parameters }) => (toolSlug === "GITHUB_GET_A_BRANCH" ? { data: { name: parameters.branch, commit: { sha: "sha-feature" } } } : { data: { ok: true } });
  const card = await router.executeToolCall({ name: "stage_commit_edit", arguments: { repo: "octo/app", branch: "feature", path: "a.txt", content: "hello", message: "Add a" } }, "commit it", { userId });
  assert.equal(card.kind, "pending_approval", "still approval-gated");
  assert.deepEqual(provider.calls.map((call) => call.toolSlug), ["GITHUB_GET_A_BRANCH"], "only the branch read before approval; nothing written");
});

test("read_email still maps messageId to message_id (unchanged by this change)", () => {
  assert.deepEqual(pickToolArguments("gmail_get_message", { messageId: "m-1" }), { message_id: "m-1" });
});
