process.env.COMPOSIO_API_KEY = "ck_test_fixture_only";
/**
 * stage_commit_edit commits only to the branch its approval card names (2026-11-26).
 *
 * GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS falls back to the repository's default branch when the branch it is given does not exist, so a commit
 * approved for a new branch could land on the default branch. The card now checks the branch first and says when a new branch will be
 * created; after approval the branch is checked again, created from the default branch only when the card said so, confirmed, and only then
 * committed to by name. Doubles only: an in-memory database and a stateful GitHub double (branches, references, commits). No network.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";
process.env.BETTER_AUTH_SECRET ||= "test-only-auth-secret-not-used-for-anything-real";

const client = new PGlite();
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, {
  namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } },
});
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (_req, res) => res.status(401).end(), loadOptionalSession: (_req, _res, next) => next() },
});

// A small GitHub: one repository with a default branch, its branches (name -> head sha), and the commits sent to it.
const gh = { branches: new Map(), defaultBranch: "main", commits: [], calls: [], failCreate: false, failBranchRead: false };
const notFound = () => Object.assign(new Error("Branch not found"), { httpStatus: 404, code: "provider_rejected" });
const WRITES = new Set(["GITHUB_CREATE_A_REFERENCE", "stage_commit_edit", "GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS"]);
// Exercise the dormant branch logic with a synthetic mapped permission.
// The real policy is denied in the full catalog and old-card suites.
mock.module(new URL("../src/connectors/write-policy.js", import.meta.url).href, {
  namedExports: { mappedWrite: (id, name) => id === "github" && name === "stage_commit_edit" },
});
const adapterHref = new URL("../src/connectors/composio-adapter.js", import.meta.url).href;
const adapter = await import(adapterHref);
mock.module(adapterHref, {
  namedExports: {
    ...Object.fromEntries(Object.entries(adapter).filter(([name]) => name !== "executeComposioTool")),
    executeComposioTool: async ({ toolSlug, parameters }) => {
      gh.calls.push({ toolSlug, parameters });
      if (toolSlug === "GITHUB_GET_A_BRANCH") {
        if (gh.failBranchRead) throw Object.assign(new Error("Service unavailable"), { httpStatus: 503 });
        const sha = gh.branches.get(parameters.branch);
        if (!sha) throw notFound();
        return { data: { name: parameters.branch, commit: { sha }, protected: false } };
      }
      if (toolSlug === "GITHUB_GET_A_REPOSITORY") return { data: { full_name: `${parameters.owner}/${parameters.repo}`, default_branch: gh.defaultBranch } };
      if (toolSlug === "GITHUB_CREATE_A_REFERENCE") {
        if (gh.failCreate) throw Object.assign(new Error("Reference update failed"), { httpStatus: 422 });
        gh.branches.set(parameters.ref.replace(/^refs\/heads\//, ""), parameters.sha);
        return { data: { ref: parameters.ref, object: { sha: parameters.sha } } };
      }
      if (toolSlug === "stage_commit_edit") {
        // The provider's documented fallback, so a test would see a commit land on the wrong branch if the app ever sent one.
        const branch = gh.branches.has(parameters.branch) ? parameters.branch : gh.defaultBranch;
        gh.commits.push({ branch, path: parameters.path, owner: parameters.owner, repo: parameters.repo });
        return { data: { content: { path: parameters.path }, commit: { sha: `c${gh.commits.length}` } } };
      }
      throw new Error(`unexpected provider action ${toolSlug}`);
    },
  },
});
const { connectUserConnector, approveAndExecuteAction, getActionForUser } = await import("../src/connectors/service.js");
const router = await import("../src/chat/router.js");
const B = await import("../src/connectors/github-branch.js");

let n = 0;
async function githubUser() {
  const userId = `branch-user-${++n}`;
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false) ON CONFLICT DO NOTHING", [userId]);
  await connectUserConnector(userId, "github", { accessToken: "tok_github_test", scopes: [], metadata: { accountId: `acct_github_${userId}` } });
  return userId;
}
function reset({ branches = { main: "sha-main" } } = {}) {
  gh.branches = new Map(Object.entries(branches)); gh.commits = []; gh.calls = []; gh.failCreate = false; gh.failBranchRead = false;
}
const commitArgs = (branch) => ({ repo: "octo/app", branch, path: "notes/a.txt", content: "hello", message: "Add a" });
const slugs = () => gh.calls.map((call) => call.toolSlug);
const prepare = (userId, branch) => router.executeToolCall({ name: "stage_commit_edit", arguments: commitArgs(branch) }, "commit it", { userId });

test("branch exists: the card says so, and the commit goes to that branch by name; nothing is created", async () => {
  reset({ branches: { main: "sha-main", feature: "sha-feature" } });
  const userId = await githubUser();
  const card = await prepare(userId, "feature");
  assert.equal(card.kind, "pending_approval");
  assert.match(card.content, /existing branch feature in octo\/app/);
  assert.equal(card.pendingAction.payload?.createBranch, undefined, "no branch to create");
  assert.deepEqual(slugs().filter((s) => WRITES.has(s)), [], "only reads before approval");
  gh.calls = [];
  const done = await approveAndExecuteAction(userId, card.pendingAction.id, card.pendingAction.payloadHash);
  assert.equal(done.status, "completed");
  assert.deepEqual(slugs(), ["GITHUB_GET_A_BRANCH", "stage_commit_edit"], "checked again, then committed; no reference created");
  assert.deepEqual(gh.calls[1].parameters, { owner: "octo", repo: "app", branch: "feature", path: "notes/a.txt", content: "hello", message: "Add a" });
  assert.deepEqual(gh.commits, [{ branch: "feature", path: "notes/a.txt", owner: "octo", repo: "app" }]);
});

test("branch missing: the card says a new branch will be created; it is created from the default branch, then committed there", async () => {
  reset({ branches: { main: "sha-main" } });
  const userId = await githubUser();
  const card = await prepare(userId, "feature");
  assert.equal(card.kind, "pending_approval");
  assert.match(card.content, /Create a new branch feature from main in octo\/app, then commit notes\/a\.txt to it/);
  assert.equal(card.pendingAction.payload?.createBranch, true, "the approval covers creating the branch");
  assert.equal(card.pendingAction.payload?.baseBranch, "main");
  assert.deepEqual(slugs().filter((s) => WRITES.has(s)), [], "nothing created or committed before approval");
  assert.equal(gh.branches.has("feature"), false);
  gh.calls = [];
  const done = await approveAndExecuteAction(userId, card.pendingAction.id, card.pendingAction.payloadHash);
  assert.equal(done.status, "completed");
  assert.deepEqual(slugs(), ["GITHUB_GET_A_BRANCH", "GITHUB_GET_A_BRANCH", "GITHUB_CREATE_A_REFERENCE", "GITHUB_GET_A_BRANCH", "stage_commit_edit"], "check, read the base, create, confirm, commit");
  assert.deepEqual(gh.calls[2].parameters, { owner: "octo", repo: "app", ref: "refs/heads/feature", sha: "sha-main" }, "created from the default branch's head");
  assert.equal(gh.calls[4].parameters.branch, "feature");
  assert.deepEqual(gh.commits, [{ branch: "feature", path: "notes/a.txt", owner: "octo", repo: "app" }], "the commit is on the new branch, not main");
});

test("branch creation fails: nothing is committed, and the approval is recorded as failed", async () => {
  reset({ branches: { main: "sha-main" } });
  const userId = await githubUser();
  const card = await prepare(userId, "feature");
  assert.equal(card.pendingAction.payload?.createBranch, true);
  gh.calls = []; gh.failCreate = true;
  await assert.rejects(approveAndExecuteAction(userId, card.pendingAction.id, card.pendingAction.payloadHash), /couldn't create the branch feature in octo\/app, so nothing was committed/);
  assert.deepEqual(slugs(), ["GITHUB_GET_A_BRANCH", "GITHUB_GET_A_BRANCH", "GITHUB_CREATE_A_REFERENCE", "GITHUB_GET_A_BRANCH"], "no commit was sent");
  assert.deepEqual(gh.commits, [], "nothing committed, on any branch");
  const action = await getActionForUser(userId, card.pendingAction.id);
  assert.equal(action.status, "failed");
  assert.equal(action.result.code, "branch_create_failed");
  assert.equal(action.result.dispatchStatus, "pre_dispatch_failure");
});

test("a card for an existing branch never creates one: if the branch is gone at approval, nothing is created or committed", async () => {
  reset({ branches: { main: "sha-main", feature: "sha-feature" } });
  const userId = await githubUser();
  const card = await prepare(userId, "feature");
  assert.match(card.content, /existing branch feature/);
  gh.branches.delete("feature"); gh.calls = [];
  await assert.rejects(approveAndExecuteAction(userId, card.pendingAction.id, card.pendingAction.payloadHash), /no longer exists in octo\/app/);
  assert.deepEqual(slugs(), ["GITHUB_GET_A_BRANCH"], "checked, then stopped");
  assert.deepEqual(gh.commits, []);
});

test("no card when the branch cannot be checked, the repository is not owner/name, or the branch name is invalid", async () => {
  reset({ branches: { main: "sha-main" } });
  const userId = await githubUser();
  gh.failBranchRead = true;
  const unknown = await prepare(userId, "feature");
  assert.equal(unknown.kind, "connector_notice");
  assert.match(unknown.content, /couldn't check whether the branch feature exists/);
  gh.failBranchRead = false; gh.calls = [];
  const bare = await router.executeToolCall({ name: "stage_commit_edit", arguments: { ...commitArgs("feature"), repo: "app" } }, "commit it", { userId });
  assert.equal(bare.kind, "clarification");
  const invalid = await prepare(userId, "bad..name");
  assert.equal(invalid.kind, "connector_notice");
  assert.deepEqual(slugs().filter((s) => WRITES.has(s)), []);
  assert.deepEqual(gh.commits, []);
});

test("helpers: repository parsing and branch names", () => {
  assert.deepEqual(B.parseRepository("octo/app"), { owner: "octo", repo: "app" });
  assert.deepEqual(B.parseRepository("octo/app.git"), { owner: "octo", repo: "app" });
  assert.deepEqual(B.parseRepository("app", "octo"), { owner: "octo", repo: "app" });
  for (const bad of ["app", "a/b/c", "../x", "octo/..", "", null]) assert.equal(B.parseRepository(bad), null, String(bad));
  for (const good of ["feature", "fix/thing-1", "release-2026.11"]) assert.equal(B.validBranchName(good), true, good);
  for (const bad of ["", "HEAD", "a..b", "-x", "/x", "x/", "x.lock", "a b", "a~b", "a:b", "x.", "a//b"]) assert.equal(B.validBranchName(bad), false, bad);
});
