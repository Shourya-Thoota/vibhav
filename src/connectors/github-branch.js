// The branch a GitHub commit goes to (2026-11-26).
//
// GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS falls back to the repository's default branch when the branch it is given does not exist (the
// provider's own schema says so). A commit approved for branch X could therefore land on the default branch. These helpers make the branch
// explicit on both sides of the approval:
//   before the card:      the branch is checked; a missing one is named on the card as a new branch to be created from the default branch
//   after approval:       the branch is checked again; it is created only when the card said so, and confirmed before anything is committed
// A commit is never sent unless the branch the card names exists at that moment. `execute(slug, parameters)` runs one provider action and
// returns its data, or throws.

export const BRANCH_READ_SLUG = "GITHUB_GET_A_BRANCH";
export const REPOSITORY_READ_SLUG = "GITHUB_GET_A_REPOSITORY";
export const CREATE_REFERENCE_SLUG = "GITHUB_CREATE_A_REFERENCE";

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/** owner and repo from the chat tool's `repo` ("owner/name"), or from separate fields; null when neither is a plain repository name. */
export function parseRepository(repo, owner = null) {
  const value = String(repo ?? "").trim().replace(/\.git$/i, "");
  if (owner && OWNER.test(String(owner).trim()) && REPO.test(value) && value !== "." && value !== "..") return { owner: String(owner).trim(), repo: value };
  const match = /^([^/]+)\/([^/]+)$/.exec(value);
  if (!match || !OWNER.test(match[1]) || !REPO.test(match[2]) || match[2] === "." || match[2] === "..") return null;
  return { owner: match[1], repo: match[2] };
}

/** A branch name git accepts (the common rules: no spaces or control characters, no "..", no leading "-" or "/", no trailing "/" or ".lock"). */
export function validBranchName(name) {
  const value = String(name ?? "");
  if (!value || value.length > 200 || value === "HEAD") return false;
  if (/[\s~^:?*[\\\u0000-\u001f\u007f]/.test(value)) return false;
  if (/\.\.|\/\/|@\{|^[-/.]|\/$|\.$|\.lock$|\/\./.test(value)) return false;
  return true;
}

const dataOf = (value) => (value && typeof value === "object" && value.data && typeof value.data === "object" && !Array.isArray(value.data) ? value.data : value);
const isNotFound = (error) => error?.httpStatus === 404 || /\b(?:branch not found|not found|no such branch|does not exist)\b/i.test(String(error?.message ?? ""));

/** { status: "exists", sha } | { status: "missing" } | { status: "unknown" } (the check itself failed, so nothing may rely on it). */
export async function branchStatus(execute, { owner, repo, branch }) {
  try {
    const data = dataOf(await execute(BRANCH_READ_SLUG, { owner, repo, branch }));
    const name = typeof data?.name === "string" ? data.name : null;
    const sha = typeof data?.commit?.sha === "string" ? data.commit.sha : null;
    // GitHub resolves some names (HEAD) to another branch; only an answer for this exact branch counts as "exists".
    if (name === branch && sha) return { status: "exists", sha };
    return { status: "unknown" };
  } catch (error) {
    return isNotFound(error) ? { status: "missing" } : { status: "unknown" };
  }
}

/** The repository's default branch, or null when it cannot be read. */
export async function defaultBranch(execute, { owner, repo }) {
  try {
    const data = dataOf(await execute(REPOSITORY_READ_SLUG, { owner, repo }));
    return typeof data?.default_branch === "string" && data.default_branch ? data.default_branch : null;
  } catch {
    return null;
  }
}

/**
 * What the approval card says about the branch, decided before the card is made.
 * { ok: true, exists: true } | { ok: true, exists: false, baseBranch } | { ok: false, message }
 */
export async function planCommitBranch(execute, { owner, repo, branch }) {
  if (!validBranchName(branch)) return { ok: false, message: `"${String(branch ?? "")}" is not a branch name GitHub accepts, so nothing was prepared. Which branch should this go to?` };
  const found = await branchStatus(execute, { owner, repo, branch });
  if (found.status === "exists") return { ok: true, exists: true };
  if (found.status === "unknown") return { ok: false, message: `I couldn't check whether the branch ${branch} exists in ${owner}/${repo}, so nothing was prepared and nothing was committed.` };
  const base = await defaultBranch(execute, { owner, repo });
  if (!base) return { ok: false, message: `The branch ${branch} does not exist in ${owner}/${repo}, and I couldn't read the repository's default branch to create it from, so nothing was prepared.` };
  return { ok: true, exists: false, baseBranch: base };
}

/**
 * Just before the commit, after approval. The branch the card names must exist when the commit is sent:
 *   exists                          -> ok
 *   missing, card said "create it"  -> created from the card's base branch, confirmed, then ok
 *   missing, card did not say so    -> refused (nothing is created or committed)
 *   any check or the creation fails -> refused (nothing is committed)
 * { ok: true, created } | { ok: false, code, message, created }
 */
export async function ensureCommitBranch(execute, { owner, repo, branch, createBranch = false, baseBranch = null }) {
  const label = `${owner}/${repo}`;
  if (!validBranchName(branch)) return { ok: false, created: false, code: "branch_invalid", message: `"${String(branch ?? "")}" is not a valid branch name, so nothing was committed.` };
  const found = await branchStatus(execute, { owner, repo, branch });
  if (found.status === "exists") return { ok: true, created: false };
  if (found.status === "unknown") return { ok: false, created: false, code: "branch_unverified", message: `I couldn't confirm the branch ${branch} in ${label}, so nothing was committed.` };
  if (!createBranch) {
    return { ok: false, created: false, code: "branch_missing", message: `The branch ${branch} no longer exists in ${label}, and this approval was for a commit to an existing branch, so nothing was created or committed.` };
  }
  const base = baseBranch && validBranchName(baseBranch) ? baseBranch : null;
  const from = base ? await branchStatus(execute, { owner, repo, branch: base }) : { status: "unknown" };
  if (from.status !== "exists") {
    return { ok: false, created: false, code: "branch_base_unavailable", message: `I couldn't read ${base || "the default branch"} in ${label} to create ${branch} from, so nothing was created or committed.` };
  }
  try {
    await execute(CREATE_REFERENCE_SLUG, { owner, repo, ref: `refs/heads/${branch}`, sha: from.sha });
  } catch {
    // The reference may still have been made (a lost answer), so check before deciding; a branch that now exists at the base commit is fine.
    const after = await branchStatus(execute, { owner, repo, branch });
    if (after.status !== "exists") return { ok: false, created: false, code: "branch_create_failed", message: `I couldn't create the branch ${branch} in ${label}, so nothing was committed.` };
    return { ok: true, created: true };
  }
  const confirmed = await branchStatus(execute, { owner, repo, branch });
  if (confirmed.status !== "exists") return { ok: false, created: true, code: "branch_unconfirmed", message: `The branch ${branch} was requested in ${label} but GitHub did not confirm it, so nothing was committed.` };
  return { ok: true, created: true };
}
