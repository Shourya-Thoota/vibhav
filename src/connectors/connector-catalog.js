// Full chat tool coverage for every connector (2026-11-26).
//
// Each connector already published these actions (TOOLKIT_METADATA readActions / writeActions) with a provider action mapped in
// TOOL_SLUG_MAP, but chat never offered them, so a connected Notion, Slack, Sheets, Jira, Airtable, ... could not be used from a turn.
// This catalog adds the chat-facing schemas only. Nothing here runs anything: connector ownership, enablement and approval stay where they
// are (TOOL_TO_CONNECTOR_MAP, WRITE_MUTATION_TOOLS and executeToolCall in src/chat/router.js).
//
// Rules for every entry:
//   - access "read" runs at once only because the tool is also listed as read in tool-risk.js; access "write" prepares an approval card.
//     The risk registry decides, and it fails closed: a catalog tool not listed there as read always needs approval.
//   - Schemas are strict (no extra keys) and short, because the schemas of the connectors in a turn are sent with every model call.
//   - Arguments reaching the provider are exactly the schema's properties (CATALOG_ALLOWLIST).
//   - List and search results are compacted and bounded before the model sees them (src/connectors/tool-result.js).
// Parameter names follow each provider action's documented inputs; they were not exercised against a live account in this change.

const str = (description) => ({ type: "string", description });
const int = (description) => ({ type: "integer", description });

const read = (connector, name, description, properties = {}, required = []) => ({ connector, name, access: "read", description, properties, required });
const write = (connector, name, description, properties, required) => ({
  connector, name, access: "write", description: `${description} Prepares an approval card; nothing changes until the user approves.`, properties, required,
});

const owner = str("Repository owner.");
const repo = str("Repository name.");
const pageArgs = { per_page: int("Results per page (max 50)."), page: int("Page number, from 1.") };

export const CONNECTOR_CATALOG = Object.freeze([
  // GitHub
  read("github", "github_get_repo", "Get one GitHub repository's details.", { owner, repo }, ["owner", "repo"]),
  read("github", "github_list_issues", "List issues in a GitHub repository.", { owner, repo, state: str("open, closed or all."), ...pageArgs }, ["owner", "repo"]),
  read("github", "github_list_pull_requests", "List pull requests in a GitHub repository.", { owner, repo, state: str("open, closed or all."), ...pageArgs }, ["owner", "repo"]),
  write("github", "github_create_issue", "Create a GitHub issue.", { owner, repo, title: str("Issue title."), body: str("Issue text.") }, ["owner", "repo", "title"]),
  write("github", "github_create_pull_request", "Open a GitHub pull request.", { owner, repo, title: str("Title."), head: str("Source branch."), base: str("Target branch."), body: str("Text.") }, ["owner", "repo", "title", "head", "base"]),
  // GitLab
  read("gitlab", "gitlab_get_project", "Get one GitLab project.", { project_id: str("Project id or path.") }, ["project_id"]),
  read("gitlab", "gitlab_list_issues", "List a GitLab project's issues.", { project_id: str("Project id or path."), state: str("opened, closed or all."), per_page: int("Results per page (max 50)."), page: int("Page number.") }, ["project_id"]),
  // Notion
  read("notion", "notion_search", "Search Notion pages and databases by title.", { query: str("Text to search for."), page_size: int("Results (max 50).") }),
  read("notion", "notion_get_page", "Read one Notion page.", { page_id: str("Page id from search.") }, ["page_id"]),
  read("notion", "notion_query_database", "List rows of a Notion database.", { database_id: str("Database id from search."), page_size: int("Rows (max 50).") }, ["database_id"]),
  write("notion", "notion_append_block_children", "Append one paragraph to a Notion page.", { parent_block_id: str("Page UUID."), content: str("Plain text up to 2000 characters.") }, ["parent_block_id", "content"]),
  write("one_drive", "onedrive_upload_file", "Create a new text file at the root of OneDrive. Never overwrite.", { fileName: str("Name ending in .txt."), content: str("Exact file text.") }, ["fileName", "content"]),
  write("notion", "notion_create_page", "Create a Notion page.", { parent_id: str("Parent page id."), title: str("Page title.") }, ["parent_id", "title"]),
  // Slack
  read("slack", "slack_list_channels", "List Slack channels.", { limit: int("Channels (max 50)."), cursor: str("Cursor from a previous result.") }),
  read("slack", "slack_search_messages", "Search Slack messages.", { query: str("Search text."), count: int("Results (max 50).") }, ["query"]),
  write("slack", "slack_post_message", "Post a Slack message.", { channel: str("Channel id."), text: str("Message text.") }, ["channel", "text"]),
  write("slack", "slack_send_dm", "Open a Slack direct-message conversation with a user (it does not send a message).", { users: str("User id.") }, ["users"]),
  // Outlook and OneDrive
  read("outlook", "outlook_list_messages", "List or search Outlook messages. Use sentitems to check sent mail. A match is not delivery confirmation.", { top: int("Messages (max 50)."), folder: str("Folder, e.g. inbox or sentitems."), search: str("Search terms."), subject_contains: str("Partial subject.") }),
  write("outlook", "outlook_send_mail", "Send an Outlook email.", { to_email: str("Recipient address."), subject: str("Subject."), body: str("Plain-text body.") }, ["to_email", "subject", "body"]),
  read("one_drive", "onedrive_search_files", "Search OneDrive files by name or text.", { q: str("Search text.") }, ["q"]),
  // Linear, Jira, Trello
  read("linear", "linear_list_issues", "List Linear issues.", { first: int("Issues (max 50)."), after: str("Cursor from a previous result.") }),
  read("linear", "linear_list_projects", "List Linear projects.", { first: int("Projects (max 50)."), after: str("Cursor from a previous result.") }),
  read("jira", "jira_search_issues", "Search Jira issues with JQL.", { jql: str("JQL query."), max_results: int("Issues (max 50).") }, ["jql"]),
  read("jira", "jira_get_issue", "Read one Jira issue.", { issue_id_or_key: str("Issue key, e.g. PROJ-12.") }, ["issue_id_or_key"]),
  read("trello", "trello_list_boards", "List the user's Trello boards.", { idMember: str("Member id; use me.") }),
  read("trello", "trello_search", "Search Trello cards and boards.", { query: str("Search text.") }, ["query"]),
  // Dropbox and Airtable
  read("dropbox", "dropbox_list_folder", "List a Dropbox folder.", { path: str("Folder path; empty for the root.") }),
  read("dropbox", "dropbox_search", "Search Dropbox files and folders.", { query: str("Search text.") }, ["query"]),
  read("airtable", "airtable_list_records", "List records in an Airtable table.", { base_id: str("Base id."), table_id_or_name: str("Table id or name."), max_records: int("Records (max 50).") }, ["base_id", "table_id_or_name"]),
  read("airtable", "airtable_get_record", "Read one Airtable record.", { base_id: str("Base id."), table_id_or_name: str("Table id or name."), record_id: str("Record id.") }, ["base_id", "table_id_or_name", "record_id"]),
  // Google Sheets
  read("googlesheets", "google_sheets_search", "Search Google Sheets by name.", { query: str("Text in the spreadsheet name.") }),
  read("googlesheets", "google_sheets_get_info", "Get a spreadsheet's sheets and size.", { spreadsheet_id: str("Spreadsheet id.") }, ["spreadsheet_id"]),
  read("googlesheets", "google_sheets_values_get", "Read a cell range from a spreadsheet.", { spreadsheet_id: str("Spreadsheet id."), range: str("A1 range, e.g. Sheet1!A1:F50.") }, ["spreadsheet_id", "range"]),
]);

/** The largest number of items any catalog list or search asks a provider for: list sizes are capped here, not left to the model. */
export const CATALOG_MAX_PAGE_SIZE = 50;
const SIZE_ARGS = new Set(["per_page", "page_size", "limit", "count", "top", "first", "max_results", "max_records"]);

/** Arguments sent to the provider: only the schema's own keys, and any page size capped. */
export function catalogArguments(name, args = {}) {
  const entry = CONNECTOR_CATALOG.find((item) => item.name === name);
  if (!entry) return args;
  const out = {};
  for (const key of Object.keys(entry.properties)) {
    const value = args?.[key];
    if (value === undefined || value === null || value === "") continue;
    out[key] = SIZE_ARGS.has(key) ? Math.max(1, Math.min(CATALOG_MAX_PAGE_SIZE, Number.parseInt(value, 10) || CATALOG_MAX_PAGE_SIZE)) : value;
  }
  return out;
}

export const CATALOG_CHAT_TOOLS = Object.freeze(CONNECTOR_CATALOG.map((entry) => ({
  type: "function",
  function: {
    name: entry.name,
    description: entry.description,
    parameters: { type: "object", properties: entry.properties, ...(entry.required.length ? { required: entry.required } : {}), additionalProperties: false },
  },
})));
export const CATALOG_ALLOWLIST = Object.freeze(Object.fromEntries(CONNECTOR_CATALOG.map((entry) => [entry.name, Object.keys(entry.properties)])));
export const CATALOG_TOOL_NAMES = Object.freeze(new Set(CONNECTOR_CATALOG.map((entry) => entry.name)));
