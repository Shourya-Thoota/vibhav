// Listing the repositories of the person's connected GitHub account (2026-11-26).
//
// "List my repos" used to reach only the code-search tool, whose verbose results (capped at 9,000 characters each) were asked for again and
// again until the tool results no longer fitted the request, and the turn ended with "The response needs more context than can safely
// fit". This lists repositories directly, page by page, and keeps each one to the fields an answer needs.
//
// Scope is stated, never assumed:
//   owned       repositories the connected account owns (GitHub affiliation "owner")
//   accessible  the owned ones, and separately the others it can reach as a collaborator or organization member
// Pagination is explicit: a list is "complete" only when GitHub returned a short last page; otherwise it is "partial" and says why.
// Only names, visibility, addresses and a short description are returned: no tokens, no file contents, no settings.

export const LIST_REPOSITORIES_SLUG = "GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER";
export const REPOS_PER_PAGE = 100;
export const MAX_REPOSITORY_PAGES = 10; // at most 1,000 repositories per group in one turn
export const LIST_DEADLINE_MS = 30_000;
// The listing must fit the chat's per-tool result cap (9,000 characters) by design, so it is never cut mid-row.
export const REPOSITORY_LIST_CHAR_BUDGET = 8_400;
const DESCRIPTION_CHARS = 70;

const AFFILIATIONS = { owned: "owner", others: "collaborator,organization_member" };

/** The repository objects in a provider payload, wherever the envelope put them (a bare array, data, repositories, items, details). */
export function repositoriesInPayload(payload) {
  const seen = new Set();
  const visit = (value, depth) => {
    if (!value || depth > 4 || seen.has(value)) return null;
    if (typeof value === "string") {
      try { return visit(JSON.parse(value), depth + 1); } catch { return null; }
    }
    if (typeof value !== "object") return null;
    seen.add(value);
    if (Array.isArray(value)) {
      if (value.length === 0) return [];
      if (value.every((item) => item && typeof item === "object" && (typeof item.full_name === "string" || typeof item.name === "string"))) return value;
      return null;
    }
    for (const key of ["data", "repositories", "items", "details", "response_data", "result"]) {
      if (key in value) {
        const found = visit(value[key], depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return visit(payload, 0);
}

const clean = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

/** One repository, reduced to what an answer needs. */
export function compactRepository(repo) {
  const owner = clean(repo?.owner?.login ?? String(repo?.full_name ?? "").split("/")[0], 100);
  const name = clean(repo?.name ?? String(repo?.full_name ?? "").split("/")[1], 100);
  const fullName = owner && name ? `${owner}/${name}` : clean(repo?.full_name, 200);
  const visibility = typeof repo?.visibility === "string" ? repo.visibility : repo?.private === true ? "private" : repo?.private === false ? "public" : "unknown";
  const url = typeof repo?.html_url === "string" && /^https:\/\/github\.com\//.test(repo.html_url) ? repo.html_url : `https://github.com/${fullName}`;
  return {
    fullName,
    visibility,
    url,
    description: clean(repo?.description, DESCRIPTION_CHARS),
    ...(repo?.fork === true ? { fork: true } : {}),
    ...(repo?.archived === true ? { archived: true } : {}),
  };
}

/**
 * Every page of one affiliation group, bounded by page count, an overall deadline and the request's abort signal.
 * `execute(parameters)` runs the connector action and returns its payload.
 */
export async function listRepositoryGroup(execute, { affiliation, maxPages = MAX_REPOSITORY_PAGES, deadlineAt = Date.now() + LIST_DEADLINE_MS, signal = null } = {}) {
  const repositories = [];
  for (let page = 1; page <= maxPages; page += 1) {
    if (signal?.aborted) return { repositories, complete: false, reason: "cancelled" };
    if (Date.now() >= deadlineAt) return { repositories, complete: false, reason: "time_limit" };
    let payload;
    try {
      payload = await execute({ affiliation, per_page: REPOS_PER_PAGE, page, sort: "full_name" });
    } catch (error) {
      if (repositories.length === 0) throw error;
      return { repositories, complete: false, reason: "page_failed" };
    }
    const rows = repositoriesInPayload(payload);
    if (!rows) {
      if (repositories.length === 0) throw Object.assign(new Error("The repository list came back in an unexpected shape."), { code: "unexpected_shape" });
      return { repositories, complete: false, reason: "page_failed" };
    }
    repositories.push(...rows.map(compactRepository));
    if (rows.length < REPOS_PER_PAGE) return { repositories, complete: true, reason: null };
  }
  return { repositories, complete: false, reason: "page_limit" };
}

/** Owned repositories, and (for scope "accessible") the others separately. Duplicates across groups are kept only once, as owned. */
export async function listRepositories(execute, { scope = "owned", ...options } = {}) {
  const owned = await listRepositoryGroup(execute, { ...options, affiliation: AFFILIATIONS.owned });
  if (scope !== "accessible") return { scope: "owned", owned, others: null };
  let others;
  try {
    others = await listRepositoryGroup(execute, { ...options, affiliation: AFFILIATIONS.others });
  } catch {
    others = { repositories: [], complete: false, reason: "page_failed" };
  }
  const ownedNames = new Set(owned.repositories.map((repo) => repo.fullName.toLowerCase()));
  others = { ...others, repositories: others.repositories.filter((repo) => !ownedNames.has(repo.fullName.toLowerCase())) };
  return { scope: "accessible", owned, others };
}

const REASONS = {
  page_limit: `GitHub had more than ${MAX_REPOSITORY_PAGES * REPOS_PER_PAGE} in this group; only the first ${MAX_REPOSITORY_PAGES * REPOS_PER_PAGE} were read in this turn`,
  time_limit: "reading stopped at the time limit for one reply",
  page_failed: "a later page could not be read from GitHub",
  cancelled: "the request was stopped",
};

const row = (repo) => `- ${repo.fullName} (${repo.visibility}${repo.fork ? ", fork" : ""}${repo.archived ? ", archived" : ""})${repo.description ? ` — ${repo.description}` : ""}`;

/**
 * The tool result the model reads: counts and completeness first, then as many rows as fit the budget (whole rows only), and the exact
 * number left out. Addresses are https://github.com/<owner>/<name>, stated once instead of repeated per row.
 */
export function formatRepositoryList(result, { charBudget = REPOSITORY_LIST_CHAR_BUDGET } = {}) {
  const groups = [["Owned by the connected account", result.owned]];
  if (result.others) groups.push(["Other repositories the account can access (collaborator or organization member)", result.others]);
  const header = [
    "GitHub repository list (trusted connector result).",
    `Scope: ${result.scope === "accessible" ? "repositories the connected account owns, and separately other repositories it can access" : "repositories the connected account owns only (not ones it can access as a collaborator or organization member)"}.`,
    "Each repository's address is https://github.com/<owner>/<name>.",
  ];
  for (const [label, group] of groups) {
    header.push(`${label}: ${group.repositories.length} read; ${group.complete ? "this is the complete list" : `NOT complete: ${REASONS[group.reason] ?? "reading stopped early"}`}.`);
  }
  let text = header.join("\n");
  const shownCounts = [];
  for (const [label, group] of groups) {
    let shown = 0;
    const section = [`\n\n${label}:`];
    let sectionText = section.join("");
    for (const repo of group.repositories) {
      const line = `\n${row(repo)}`;
      // Leave room for the closing note of this and any following section.
      if (text.length + sectionText.length + line.length > charBudget - 400) break;
      sectionText += line;
      shown += 1;
    }
    if (group.repositories.length === 0) sectionText += "\n(none)";
    text += sectionText;
    shownCounts.push([label, shown, group.repositories.length]);
  }
  const omitted = shownCounts.filter(([, shown, total]) => shown < total);
  const rules = [
    "\n\nWhen you answer:",
    "- Say which scope this covers.",
    ...(omitted.length
      ? [`- Only part of what was read is listed above (${omitted.map(([label, shown, total]) => `${label.split(" (")[0].toLowerCase()}: ${shown} of ${total}`).join("; ")}). Say how many were found and how many are shown, and offer to narrow the list (by name, owner or visibility).`]
      : []),
    ...(groups.some(([, group]) => !group.complete) ? ["- The list is not complete. Never say these are all of the repositories; give the reason above."] : ["- The list above is complete for its scope."]),
  ];
  return `${text}${rules.join("\n")}`;
}
