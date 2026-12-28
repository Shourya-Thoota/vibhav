// Connector tools, Batch 0 (2026-11-29): Shortcut, Toggl Track, Clockify, Coda and Raindrop.io. 69 tools: 41 read, 16 write, 12 destructive.
//
// Every tool here is declared with its risk level, and the same names are listed by hand in tool-risk.js (READ_TOOLS, WRITE_TOOLS,
// DESTRUCTIVE_TOOLS); test/connector-tools-batch-0.test.js fails if the two disagree. The registry decides and fails closed: a tool that is
// not listed there as read always needs approval.
//
// What each entry carries:
//   name        the chat tool's name (the provider action's slug, lower case)
//   slug        the provider action it runs
//   risk        "read" runs at once; "write" asks once on a card showing the target and the content; "destructive" (deletes, bulk changes,
//               anything that cannot be taken back) always asks, on its own card, with its reason
//   properties  the strict schema the model sees. Arguments reaching the provider are exactly these keys (renamed where the provider's own
//               name is not a plain identifier, such as Clockify's "page-size"), so a card shows exactly what will be sent.
//   describe    the card's one-line title: what will change, and where
//   reason      (destructive) the sentence the card shows under its title
//   note        (optional) a sentence the card adds when the effect reaches other people, such as Shortcut notifying a story's followers
//
// Fields that are left out on purpose: those that change who can see something (Raindrop's and Clockify's "public"), act as another person
// (Shortcut's comment author_id) or add other people (Shortcut followers, Clockify task assignees). Those need a destructive-level card of
// their own and are not in this batch.
//
// Clockify: reading time entries, and the two bulk time-entry tools, need the person's own Clockify user id. The app reads it first with
// CLOCKIFY_GET_CURRENTLY_LOGGED_IN_USER_INFO (clockify-self.js) and sets it itself; the model cannot name another person's id.
//
// Parameter names follow each action's published input schema (read-only catalog check, 2026-11-28 and 2026-11-29). Nothing here was run
// against a live account.

// A field whose name says what it is carries no description: every schema of a loaded connector goes with each model call, so the words are
// kept to what the name does not already say (a one-connector turn stays within its budget, test/connector-catalog.test.js).
const withText = (schema, description) => (description ? { ...schema, description } : schema);
const str = (description) => withText({ type: "string" }, description);
const int = (description) => withText({ type: "integer" }, description);
const bool = (description) => withText({ type: "boolean" }, description);
const strs = (description) => withText({ type: "array", items: { type: "string" } }, description);
const ints = (description) => withText({ type: "array", items: { type: "integer" } }, description);
const oneOf = (values, description) => withText({ type: "string", enum: values }, description);

const APPROVAL = " Asks the user first.";
const CONFIRM = " Asks the user to confirm first.";

/** Page-size arguments: capped here, never left to the model. The value is the largest the app ever asks for. */
const SIZE_CAPS = Object.freeze({ page_size: 50, limit: 50, per_page: 50, pageSize: 50 });

const list = (items, max = 6) => {
  const values = (Array.isArray(items) ? items : []).map(String);
  if (!values.length) return "none listed";
  return values.length > max ? `${values.slice(0, max).join(", ")} and ${values.length - max} more` : values.join(", ");
};
const count = (items, one, many) => `${Array.isArray(items) ? items.length : 0} ${Array.isArray(items) && items.length === 1 ? one : many}`;
const quoted = (value, fallback = "Untitled") => `"${String(value ?? "").trim() || fallback}"`;

const tool = (connector, risk) => (slug, description, properties = {}, required = [], extra = {}) => ({
  connector,
  risk,
  slug,
  name: slug.toLowerCase(),
  description: description + (risk === "write" ? APPROVAL : risk === "destructive" ? CONFIRM : ""),
  properties,
  required,
  rename: extra.rename ?? {},
  sizeCaps: extra.sizeCaps ?? {},
  describe: extra.describe ?? null,
  reason: extra.reason ?? null,
  note: extra.note ?? null,
});

// ---- Shortcut ---------------------------------------------------------------------------------------------------------------------------
const sR = tool("shortcut", "read");
const sW = tool("shortcut", "write");
const sD = tool("shortcut", "destructive");
const storyId = int();
const searchArgs = { query: str(), page_size: int("Max 25."), next: str("Next-page token.") };
const storyType = oneOf(["feature", "bug", "chore"]);
const SHORTCUT_COMMENT_NOTE = "Shortcut notifies everyone following this story about this comment.";
const SHORTCUT_OWNER_NOTE = "If owners are set, Shortcut notifies them.";

const SHORTCUT = [
  sR("SHORTCUT_LIST_PROJECTS", "List Shortcut projects."),
  sR("SHORTCUT_LIST_WORKFLOWS", "List Shortcut workflows and their states."),
  sR("SHORTCUT_LIST_STORIES", "List a Shortcut project's stories.", { project__public__id: int(), includes_description: bool() }, ["project__public__id"]),
  sR("SHORTCUT_SEARCH_STORIES", "Search Shortcut stories.", searchArgs, ["query"], { sizeCaps: { page_size: 25 } }),
  sR("SHORTCUT_SEARCH", "Search Shortcut stories, epics and more.", { ...searchArgs, entity_types: { type: "array", items: { type: "string", enum: ["story", "epic", "iteration", "objective"] } } }, ["query"], { sizeCaps: { page_size: 25 } }),
  sR("SHORTCUT_GET_STORY", "Read one Shortcut story.", { story__public__id: storyId }, ["story__public__id"]),
  sR("SHORTCUT_LIST_STORY_COMMENT", "List a Shortcut story's comments.", { story__public__id: storyId }, ["story__public__id"]),
  sR("SHORTCUT_LIST_EPICS", "List Shortcut epics.", { includes_description: bool() }),
  sR("SHORTCUT_LIST_EPICS_PAGINATED", "List Shortcut epics by page.", { page: int(), page_size: int("Max 50."), includes_description: bool() }),
  sR("SHORTCUT_LIST_MEMBERS", "List Shortcut members.", { org__public__id: str() }),
  sR("SHORTCUT_LIST_MEMBERS_SLIM", "List Shortcut members, names and ids only."),
  sR("SHORTCUT_GET_MEMBER", "Read one Shortcut member.", { member__public__id: str(), org__public__id: str() }, ["member__public__id"]),
  sW("SHORTCUT_CREATE_STORY", "Create a Shortcut story.", {
    name: str(), project_id: int(), workflow_state_id: int(), description: str(), story_type: storyType, owner_ids: strs(),
  }, ["name"], { describe: (a) => `Create Shortcut story ${quoted(a.name)}${a.project_id ? ` in project ${a.project_id}` : ""}`, note: SHORTCUT_OWNER_NOTE }),
  sW("SHORTCUT_UPDATE_STORY", "Change a Shortcut story.", {
    story__public__id: storyId, name: str(), description: str(), workflow_state_id: int(), story_type: storyType, owner_ids: strs(), archived: bool(),
  }, ["story__public__id"], { describe: (a) => `Change Shortcut story ${a.story__public__id}`, note: SHORTCUT_OWNER_NOTE }),
  sW("SHORTCUT_CREATE_STORY_COMMENT", "Comment on a Shortcut story.", { story__public__id: storyId, text: str(), parent_id: int() }, ["story__public__id", "text"],
    { describe: (a) => `Comment on Shortcut story ${a.story__public__id}`, note: SHORTCUT_COMMENT_NOTE }),
  sW("SHORTCUT_UPDATE_STORY_COMMENT", "Replace a Shortcut comment's text.", { story__public__id: storyId, comment__public__id: int(), text: str() }, ["story__public__id", "comment__public__id", "text"],
    { describe: (a) => `Change comment ${a.comment__public__id} on Shortcut story ${a.story__public__id}`, note: SHORTCUT_COMMENT_NOTE }),
  sD("SHORTCUT_DELETE_STORY", "Delete a Shortcut story.", { story__public__id: storyId }, ["story__public__id"],
    { describe: (a) => `Delete Shortcut story ${a.story__public__id}`, reason: "This permanently deletes the Shortcut story. It can't be undone." }),
  sD("SHORTCUT_DELETE_MULTIPLE_STORIES", "Delete several archived Shortcut stories.", { story_ids: ints() }, ["story_ids"],
    { describe: (a) => `Delete ${count(a.story_ids, "Shortcut story", "Shortcut stories")}: ${list(a.story_ids)}`, reason: "This permanently deletes every story listed here at once. It can't be undone." }),
  sD("SHORTCUT_UPDATE_MULTIPLE_STORIES", "Change several Shortcut stories at once.", {
    story_ids: ints(), workflow_state_id: int(), project_id: int(), archived: bool(), owner_ids_add: strs(), owner_ids_remove: strs(),
  }, ["story_ids"], { describe: (a) => `Change ${count(a.story_ids, "Shortcut story", "Shortcut stories")} at once: ${list(a.story_ids)}`, reason: "This changes every story listed here at once, and Shortcut may notify the people following them." }),
];

// ---- Toggl Track --------------------------------------------------------------------------------------------------------------------------
const tR = tool("toggl_track", "read");
const tW = tool("toggl_track", "write");
const tD = tool("toggl_track", "destructive");
const workspaceId = int();
const timeEntryId = int();
const entryFields = { start: str("ISO 8601."), stop: str("ISO 8601."), duration: int("Seconds."), description: str(), project_id: int(), task_id: int(), tags: strs("Tag names."), billable: bool() };

const TOGGL_TRACK = [
  tR("TOGGL_TRACK_LIST_WORKSPACES", "List Toggl Track workspaces and their ids."),
  tR("TOGGL_TRACK_LIST_WORKSPACE_RESOURCES", "List a Toggl Track workspace's projects, clients, tags or tasks.", {
    workspace_id: workspaceId, resource_type: oneOf(["project", "client", "tag", "task"]), search: str(), page_size: int("Max 50."), project_id: int("For tasks."), next_cursor: str(),
  }, ["workspace_id", "resource_type"]),
  tR("TOGGL_TRACK_LIST_TIME_ENTRIES", "List Toggl Track time entries between two dates.", { start_date: str("e.g. 2026-11-01"), end_date: str("e.g. 2026-11-30") }, ["start_date", "end_date"]),
  tR("TOGGL_TRACK_GET_TIME_ENTRY", "Read one Toggl Track time entry.", { time_entry_id: timeEntryId }, ["time_entry_id"]),
  tR("TOGGL_TRACK_GET_CURRENT_TIME_ENTRY", "Read the running Toggl Track timer, if any."),
  tW("TOGGL_TRACK_CREATE_TIME_ENTRY", "Add a Toggl Track time entry; without stop or duration it starts a timer.", { workspace_id: workspaceId, ...entryFields }, ["workspace_id", "start"],
    { describe: (a) => `Add a Toggl Track time entry${a.description ? ` ${quoted(a.description)}` : ""} starting ${a.start ?? "now"}`, note: "Without a stop time or a duration this starts a running timer. Tag names that don't exist yet are created." }),
  tW("TOGGL_TRACK_STOP_TIME_ENTRY", "Stop a running Toggl Track timer.", { workspace_id: workspaceId, time_entry_id: timeEntryId }, ["workspace_id", "time_entry_id"],
    { describe: (a) => `Stop Toggl Track time entry ${a.time_entry_id}` }),
  tW("TOGGL_TRACK_UPDATE_TIME_ENTRY", "Change a Toggl Track time entry.", { workspace_id: workspaceId, time_entry_id: timeEntryId, ...entryFields }, ["workspace_id", "time_entry_id"],
    { describe: (a) => `Change Toggl Track time entry ${a.time_entry_id}` }),
  tW("TOGGL_TRACK_CREATE_PROJECT", "Create a Toggl Track project.", {
    workspace_id: workspaceId, name: str(), color: str("Hex, e.g. #06aaf5."), active: bool(), is_private: bool(), client_id: int(), start_date: str(), end_date: str(),
  }, ["workspace_id", "name"], { describe: (a) => `Create Toggl Track project ${quoted(a.name)}` }),
  tD("TOGGL_TRACK_DELETE_TIME_ENTRY", "Delete a Toggl Track time entry.", { workspace_id: workspaceId, time_entry_id: timeEntryId }, ["workspace_id", "time_entry_id"],
    { describe: (a) => `Delete Toggl Track time entry ${a.time_entry_id}`, reason: "This permanently deletes the time entry from Toggl Track. It can't be undone." }),
];

// ---- Clockify ---------------------------------------------------------------------------------------------------------------------------
const cR = tool("clockify", "read");
const cW = tool("clockify", "write");
const cD = tool("clockify", "destructive");
const cws = str();
const page = { page: int(), page_size: int("Max 50.") };
const PAGE_SIZE = { page_size: "page-size" };
const clockifyEntry = { start: str("ISO 8601."), end: str("Omit for a running timer."), description: str(), projectId: str(), taskId: str(), tagIds: strs(), billable: bool() };

const CLOCKIFY = [
  cR("CLOCKIFY_GET_CURRENTLY_LOGGED_IN_USER_INFO", "Read the connected Clockify user."),
  cR("CLOCKIFY_GET_ALL_MY_WORKSPACES", "List the user's Clockify workspaces and their ids."),
  cR("CLOCKIFY_GET_WORKSPACE_INFO", "Read a Clockify workspace's settings.", { workspaceId: cws }, ["workspaceId"]),
  cR("CLOCKIFY_GET_TIME_ENTRIES", "List the user's Clockify time entries.", { workspaceId: cws, start: str(), end: str(), project: str("Project id."), in_progress: bool(), ...page }, ["workspaceId"],
    { rename: { ...PAGE_SIZE, in_progress: "in-progress" } }),
  cR("CLOCKIFY_GET_TIME_ENTRY", "Read one Clockify time entry.", { workspaceId: cws, id: str() }, ["workspaceId", "id"]),
  cR("CLOCKIFY_GET_PROJECTS", "List Clockify projects.", { workspaceId: cws, name: str(), archived: bool(), ...page }, ["workspaceId"], { rename: PAGE_SIZE }),
  cR("CLOCKIFY_GET_PROJECT", "Read one Clockify project.", { workspaceId: cws, projectId: str() }, ["workspaceId", "projectId"]),
  cR("CLOCKIFY_GET_TASKS", "List a Clockify project's tasks.", { workspaceId: cws, projectId: str(), ...page }, ["workspaceId", "projectId"], { rename: PAGE_SIZE }),
  cR("CLOCKIFY_GET_TAGS", "List Clockify tags.", { workspaceId: cws, ...page }, ["workspaceId"], { rename: PAGE_SIZE }),
  cR("CLOCKIFY_GET_CLIENTS", "List Clockify clients.", { workspaceId: cws, ...page }, ["workspaceId"], { rename: PAGE_SIZE }),
  cR("CLOCKIFY_FILTER_WORKSPACE_USERS", "List the people in a Clockify workspace.", { workspaceId: cws, name: str(), page: int(), pageSize: int("Max 50.") }, ["workspaceId"]),
  cW("CLOCKIFY_CREATE_TIME_ENTRY", "Add a Clockify time entry for the user.", { workspaceId: cws, ...clockifyEntry }, ["workspaceId", "start"],
    { describe: (a) => `Add a Clockify time entry${a.description ? ` ${quoted(a.description)}` : ""} starting ${a.start}` }),
  cW("CLOCKIFY_UPDATE_TIME_ENTRY", "Change a Clockify time entry.", { workspaceId: cws, id: str(), ...clockifyEntry }, ["workspaceId", "id", "start"],
    { describe: (a) => `Change Clockify time entry ${a.id}` }),
  cW("CLOCKIFY_CREATE_NEW_PROJECT", "Create a Clockify project.", { workspaceId: cws, name: str(), billable: bool(), clientId: str() }, ["workspaceId", "name"],
    { describe: (a) => `Create Clockify project ${quoted(a.name)}` }),
  cW("CLOCKIFY_CREATE_TASK", "Create a task on a Clockify project.", { workspaceId: cws, projectId: str(), name: str(), billable: bool() }, ["workspaceId", "projectId", "name"],
    { describe: (a) => `Create Clockify task ${quoted(a.name)} on project ${a.projectId}` }),
  cD("CLOCKIFY_DELETE_TIME_ENTRY", "Delete a Clockify time entry.", { workspaceId: cws, id: str() }, ["workspaceId", "id"],
    { describe: (a) => `Delete Clockify time entry ${a.id}`, reason: "This permanently deletes the time entry from Clockify. It can't be undone." }),
  cD("CLOCKIFY_DELETE_USER_TIME_ENTRIES", "Delete several of the user's Clockify time entries.", { workspaceId: cws, time_entry_ids: strs() }, ["workspaceId", "time_entry_ids"],
    { rename: { time_entry_ids: "time-entry-ids" }, describe: (a) => `Delete ${count(a["time-entry-ids"], "Clockify time entry", "Clockify time entries")}: ${list(a["time-entry-ids"])}`, reason: "This permanently deletes every time entry listed here at once. It can't be undone." }),
  cD("CLOCKIFY_UPDATE_TIME_ENTRIES", "Change several of the user's Clockify time entries.", {
    workspaceId: cws,
    time_entries: { type: "array", items: { type: "object", properties: { id: str(), start: str(), end: str(), description: str(), projectId: str(), billable: bool() }, required: ["id", "start"], additionalProperties: false } },
  }, ["workspaceId", "time_entries"], { describe: (a) => `Change ${count(a.time_entries, "Clockify time entry", "Clockify time entries")} at once: ${list((a.time_entries ?? []).map((e) => e?.id))}`, reason: "This replaces the times and details of every time entry listed here at once." }),
];

// ---- Coda -------------------------------------------------------------------------------------------------------------------------------
const dR = tool("coda", "read");
const dW = tool("coda", "write");
const dD = tool("coda", "destructive");
const docId = str();
const tableIdOrName = str("Table id or name.");
const rowIdOrName = str("Row id or name.");
const valueFormat = oneOf(["simple", "simpleWithArrays", "rich"]);
const more = { limit: int("Max 50."), pageToken: str() };

const CODA = [
  dR("CODA_LIST_AVAILABLE_DOCS", "List Coda docs.", { query: str("Text in the name."), isOwner: bool(), ...more }),
  dR("CODA_GET_INFO_ABOUT_A_DOC", "Read a Coda doc's details.", { docId }, ["docId"]),
  dR("CODA_LIST_TABLES", "List a Coda doc's tables.", { docId, ...more }, ["docId"]),
  dR("CODA_GET_A_TABLE", "Read a Coda table's details.", { docId, tableIdOrName }, ["docId", "tableIdOrName"]),
  dR("CODA_LIST_COLUMNS", "List a Coda table's columns.", { docId, tableIdOrName, ...more }, ["docId", "tableIdOrName"]),
  dR("CODA_LIST_TABLE_ROWS", "List a Coda table's rows.", { docId, tableIdOrName, query: str("column:value"), useColumnNames: bool(), valueFormat, ...more }, ["docId", "tableIdOrName"]),
  dR("CODA_GET_A_ROW", "Read one Coda row.", { docId, tableIdOrName, rowIdOrName, useColumnNames: bool(), valueFormat }, ["docId", "tableIdOrName", "rowIdOrName"]),
  dR("CODA_GET_MUTATION_STATUS", "Check whether a Coda change has been applied.", { requestId: str() }, ["requestId"]),
  dW("CODA_UPSERT_ROWS", "Add rows to a Coda table, or update rows matching the key columns.", {
    doc_id: docId, table_id_or_name: tableIdOrName,
    rows: { type: "array", items: { type: "object", properties: { cells: { type: "array", items: { type: "object", properties: { column: str(), value: str() }, required: ["column", "value"], additionalProperties: false } } }, required: ["cells"], additionalProperties: false } },
    key_columns: strs(),
  }, ["doc_id", "table_id_or_name", "rows"], {
    describe: (a) => `Add or update ${count(a.rows, "row", "rows")} in Coda table ${a.table_id_or_name}`,
    note: "Rows that match the key columns are updated; the rest are added. Coda applies the change a few seconds later.",
  }),
  dD("CODA_DELETE_ROW", "Delete a Coda row.", { docId, tableIdOrName, rowIdOrName }, ["docId", "tableIdOrName", "rowIdOrName"],
    { describe: (a) => `Delete row ${a.rowIdOrName} from Coda table ${a.tableIdOrName}`, reason: "This deletes the row from the Coda table. It can't be undone from here." }),
  dD("CODA_DELETE_MULTIPLE_ROWS", "Delete several Coda rows.", { docId, tableIdOrName, rowIds: strs() }, ["docId", "tableIdOrName", "rowIds"],
    { describe: (a) => `Delete ${count(a.rowIds, "row", "rows")} from Coda table ${a.tableIdOrName}: ${list(a.rowIds)}`, reason: "This deletes every row listed here at once. It can't be undone from here." }),
];

// ---- Raindrop.io ------------------------------------------------------------------------------------------------------------------------
const rR = tool("raindrop", "read");
const rW = tool("raindrop", "write");
const rD = tool("raindrop", "destructive");
const bookmarkId = int();
const collectionId = int("0 all, -1 Unsorted, -99 Trash.");
const bookmarkFields = { title: str(), note: str(), excerpt: str(), tags: strs(), collection_id: int(), important: bool("Favourite.") };

const RAINDROP = [
  rR("RAINDROP_LIST_COLLECTIONS", "List Raindrop.io collections."),
  rR("RAINDROP_GET_COLLECTION", "Read one Raindrop.io collection.", { collection_id: int() }, ["collection_id"]),
  rR("RAINDROP_LIST_BOOKMARKS", "List or search Raindrop.io bookmarks.", { collection_id: collectionId, search: str(), sort: str("e.g. -created"), page: int("From 0."), per_page: int("Max 50.") }),
  rR("RAINDROP_GET_BOOKMARK", "Read one Raindrop.io bookmark and its highlights.", { raindrop_id: bookmarkId }, ["raindrop_id"]),
  rR("RAINDROP_PARSE_URL_METADATA", "Read what Raindrop.io finds for a web address, without saving it.", { url: str() }, ["url"]),
  rW("RAINDROP_CREATE_BOOKMARK", "Save a Raindrop.io bookmark.", { link: str(), ...bookmarkFields }, ["link"],
    { describe: (a) => `Save a Raindrop.io bookmark for ${a.link}` }),
  rW("RAINDROP_UPDATE_BOOKMARK", "Change a Raindrop.io bookmark.", { raindrop_id: bookmarkId, link: str(), ...bookmarkFields }, ["raindrop_id"],
    { describe: (a) => `Change Raindrop.io bookmark ${a.raindrop_id}` }),
  rW("RAINDROP_UPDATE_COLLECTION", "Rename a Raindrop.io collection or change its view.", { collection_id: int(), title: str(), view: oneOf(["list", "simple", "grid", "masonry"]), expanded: bool() }, ["collection_id"],
    { describe: (a) => `Change Raindrop.io collection ${a.collection_id}` }),
  rD("RAINDROP_DELETE_BOOKMARK", "Delete a Raindrop.io bookmark: to Trash, or for good if permanent and already in Trash.", { raindrop_id: bookmarkId, permanent: bool() }, ["raindrop_id", "permanent"],
    { describe: (a) => `${a.permanent === true ? "Permanently erase" : "Move to Trash"} Raindrop.io bookmark ${a.raindrop_id}`, reason: "This moves the bookmark to Trash, or erases it for good when it is already in Trash and permanent is on." }),
  rD("RAINDROP_CREATE_BOOKMARKS", "Save up to 100 Raindrop.io bookmarks at once.", {
    bookmarks: { type: "array", items: { type: "object", properties: { link: str(), title: str(), note: str(), tags: strs(), collection_id: int() }, required: ["link"], additionalProperties: false } },
  }, ["bookmarks"], { describe: (a) => `Save ${count(a.bookmarks, "Raindrop.io bookmark", "Raindrop.io bookmarks")} at once`, reason: "This saves every bookmark listed here in one go." }),
  rD("RAINDROP_UPDATE_BOOKMARKS", "Change many Raindrop.io bookmarks: by id, by search, or all in a collection.", {
    collection_id: collectionId, raindrop_ids: ints(), search: str(), all_bookmarks: bool("Every bookmark in the collection."), nested: bool(), tags: strs("Tags to add; [] removes all."), important: bool(), destination_collection_id: int("Move them here."),
  }, [], {
    describe: (a) => a.all_bookmarks === true
      ? `Change every Raindrop.io bookmark in collection ${a.collection_id ?? -1}`
      : a.raindrop_ids?.length ? `Change ${count(a.raindrop_ids, "Raindrop.io bookmark", "Raindrop.io bookmarks")} at once: ${list(a.raindrop_ids)}` : `Change the Raindrop.io bookmarks matching ${quoted(a.search, "the search")}`,
    reason: "This changes many bookmarks at once: the ones listed, the ones matching the search, or every bookmark in the collection.",
  }),
];

export const BATCH0_TOOLS = Object.freeze([...SHORTCUT, ...TOGGL_TRACK, ...CLOCKIFY, ...CODA, ...RAINDROP].map((entry) => Object.freeze(entry)));
export const BATCH0_TOOL_NAMES = Object.freeze(new Set(BATCH0_TOOLS.map((entry) => entry.name)));
const BY_NAME = new Map(BATCH0_TOOLS.map((entry) => [entry.name, entry]));
export const batch0Tool = (name) => BY_NAME.get(String(name ?? "")) ?? null;

/** The connectors this batch adds, for TOOLKIT_METADATA. Every tool needing a card is listed under writeActions. */
const TOOLKITS = [
  ["shortcut", "Shortcut", "Project management", "Find and read stories, epics and members. Creating, changing, commenting on and deleting stories asks you first."],
  ["toggl_track", "Toggl Track", "Productivity", "Read workspaces, projects and time entries. Starting, changing and deleting time entries asks you first."],
  ["clockify", "Clockify", "Productivity", "Read your workspaces, projects and your own time entries. Adding, changing and deleting time asks you first."],
  ["coda", "Coda", "Knowledge", "Read docs, tables and rows. Adding, updating and deleting rows asks you first."],
  ["raindrop", "Raindrop.io", "Knowledge", "Read collections and bookmarks. Saving, changing and deleting bookmarks asks you first."],
];
export const BATCH0_TOOLKITS = Object.freeze(Object.fromEntries(TOOLKITS.map(([id, name, category, description]) => [id, Object.freeze({
  id,
  name,
  namespace: `VibhavGPT/${name.replace(/[^A-Za-z0-9]/g, "")}`,
  category,
  description,
  apps: [id],
  // The connection is made on the connection service's hosted page; this field only separates connectable services from built-in ones.
  authType: "oauth2",
  requiresApprovalForWrites: true,
  writeActions: BATCH0_TOOLS.filter((entry) => entry.connector === id && entry.risk !== "read").map((entry) => entry.name),
  readActions: BATCH0_TOOLS.filter((entry) => entry.connector === id && entry.risk === "read").map((entry) => entry.name),
})])));

const providerKey = (entry, key) => entry.rename[key] ?? key;

/** Clockify tools whose user id the app fills in with the connected user's own (clockify-self.js). */
export const CLOCKIFY_SELF_TOOLS = Object.freeze(new Set(["clockify_get_time_entries", "clockify_delete_user_time_entries", "clockify_update_time_entries"]));

/** chat name -> provider slug */
export const BATCH0_SLUGS = Object.freeze(Object.fromEntries(BATCH0_TOOLS.map((entry) => [entry.name, entry.slug])));
/** chat name -> connector id */
export const BATCH0_CONNECTOR_IDS = Object.freeze(Object.fromEntries(BATCH0_TOOLS.map((entry) => [entry.name, entry.connector])));
/** chat name -> the provider argument names that may be sent (the schema's keys, in the provider's own spelling, plus any set by the app). */
export const BATCH0_ALLOWLIST = Object.freeze(Object.fromEntries(BATCH0_TOOLS.map((entry) => [entry.name, [
  ...Object.keys(entry.properties).map((key) => providerKey(entry, key)),
  ...(CLOCKIFY_SELF_TOOLS.has(entry.name) ? ["userId"] : []),
]])));

/**
 * The arguments that will be sent, in the provider's spelling: only the schema's own keys, empty values dropped, page sizes capped. The same
 * result is what an approval card shows and hashes, so the card is exactly what runs.
 */
export function batch0Arguments(name, args = {}) {
  const entry = batch0Tool(name);
  if (!entry) return { ...(args || {}) };
  const out = {};
  for (const key of Object.keys(entry.properties)) {
    const value = args?.[key];
    if (value === undefined || value === null || value === "") continue;
    const cap = entry.sizeCaps[key] ?? SIZE_CAPS[key];
    out[providerKey(entry, key)] = cap ? Math.max(1, Math.min(cap, Number.parseInt(value, 10) || cap)) : value;
  }
  return out;
}

/** The card's title for a batch tool, from the arguments in the provider's spelling. */
export function batch0ActionDescription(name, providerArgs = {}) {
  const entry = batch0Tool(name);
  if (!entry?.describe) return null;
  try {
    return entry.describe(providerArgs || {});
  } catch {
    return null;
  }
}

export const BATCH0_CHAT_TOOLS = Object.freeze(BATCH0_TOOLS.map((entry) => ({
  type: "function",
  function: {
    name: entry.name,
    description: entry.description,
    parameters: { type: "object", properties: entry.properties, ...(entry.required.length ? { required: entry.required } : {}), additionalProperties: false },
  },
})));
