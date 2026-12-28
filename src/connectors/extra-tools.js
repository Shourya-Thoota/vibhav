// Read tools added so every searchable connector can open the thing it found
// in the same turn. Schemas stay strict: object parameters, no extra keys.
const fileRead = (name, description) => ({
  name,
  description,
  properties: {
    fileId: { type: "string", description: "File id returned by search." },
    fileName: { type: "string", description: "File name, used to choose a text extractor and to label the read." },
    mimeType: { type: "string", description: "MIME type from search, when search returned one." },
  },
  required: ["fileId"],
  allow: ["file_id", "fileId", "fileName", "mime_type", "mimeType", "alt"],
});

const idRead = (name, description, idName, idDescription) => ({
  name,
  description,
  properties: {
    [idName]: { type: "string", description: idDescription },
  },
  required: [idName],
  allow: [idName],
});

export const EXTRA_READ_TOOLS = Object.freeze([
  { ...fileRead("google_drive_read_file", "Read one Google Drive file by id. Docs export as plain text, Sheets as CSV, Slides as plain text. PDFs and uploaded text, Markdown, CSV, JSON, and Word files are downloaded and returned as plain text."), connector: "googledrive", slug: "GOOGLEDRIVE_DOWNLOAD_FILE", allow: ["fileId", "mime_type"] },
  { ...idRead("gmail_get_message", "Read one Gmail message by id, including its plain-text body.", "message_id", "Gmail message id from search."), connector: "gmail", slug: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID" },
  { ...idRead("outlook_get_message", "Read one Outlook message by id, including its plain-text body.", "message_id", "Outlook message id from search."), connector: "outlook", slug: "OUTLOOK_GET_MESSAGE" },
  { ...fileRead("onedrive_read_file", "Download one OneDrive file by id and return its plain text."), connector: "one_drive", slug: "ONE_DRIVE_DOWNLOAD_FILE" },
  { ...idRead("slack_read_message", "Read one Slack message by channel and timestamp.", "channel", "Channel id."), connector: "slack", slug: "SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION", properties: { channel: { type: "string", description: "Channel id." }, ts: { type: "string", description: "Message timestamp from search." } }, required: ["channel", "ts"], allow: ["channel", "ts"] },
  { ...idRead("github_get_file", "Read one file from a GitHub repository.", "path", "File path in the repository."), connector: "github", slug: "GITHUB_GET_REPOSITORY_CONTENT", properties: { owner: { type: "string", description: "Repository owner." }, repo: { type: "string", description: "Repository name." }, path: { type: "string", description: "File path." }, ref: { type: "string", description: "Branch, tag, or commit. Optional." } }, required: ["owner", "repo", "path"], allow: ["owner", "repo", "path", "ref"] },
  { ...idRead("gitlab_get_issue", "Read one GitLab issue, including its description.", "issue_iid", "Issue number inside the project."), connector: "gitlab", slug: "GITLAB_GET_ISSUE", properties: { project_id: { type: "string", description: "Project id or path." }, issue_iid: { type: "string", description: "Issue IID." } }, required: ["project_id", "issue_iid"], allow: ["project_id", "issue_iid"] },
  { ...idRead("linear_get_issue", "Read one Linear issue, including its description.", "issue_id", "Linear issue id or identifier."), connector: "linear", slug: "LINEAR_GET_LINEAR_ISSUE" },
  { ...fileRead("dropbox_read_file", "Download one Dropbox file by its path and return its plain text."), connector: "dropbox", slug: "DROPBOX_READ_FILE", properties: { path: { type: "string", description: "Dropbox path from search, such as /Homework/notes.md." }, fileName: { type: "string", description: "File name, used to choose a text extractor and to label the read." }, mimeType: { type: "string", description: "MIME type when known." } }, required: ["path"], allow: ["path", "fileName"] },
  { ...idRead("asana_get_task", "Read one Asana task, including its notes.", "task_gid", "Asana task gid."), connector: "asana", slug: "ASANA_GET_A_TASK" },
  { ...idRead("todoist_get_task", "Read one Todoist task.", "task_id", "Todoist task id."), connector: "todoist", slug: "TODOIST_GET_TASK" },
  { ...idRead("trello_get_card", "Read one Trello card, including its description.", "card_id", "Trello card id."), connector: "trello", slug: "TRELLO_GET_CARDS_BY_ID_CARD" },
  { ...idRead("zoom_get_meeting", "Read one Zoom meeting.", "meeting_id", "Zoom meeting id."), connector: "zoom", slug: "ZOOM_GET_A_MEETING" },
  { ...idRead("clickup_get_task", "Read one ClickUp task.", "task_id", "ClickUp task id."), connector: "clickup", slug: "CLICKUP_GET_TASK" },
  { ...idRead("calendly_get_event", "Read one scheduled Calendly event.", "uuid", "Scheduled event uuid."), connector: "calendly", slug: "CALENDLY_GET_EVENT" },
]);

function toolSchema(entry) {
  return {
    type: "function",
    function: {
      name: entry.name,
      description: entry.description,
      parameters: {
        type: "object",
        properties: entry.properties,
        required: entry.required,
        additionalProperties: false,
      },
    },
  };
}

export const EXTRA_CHAT_TOOLS = Object.freeze(EXTRA_READ_TOOLS.map(toolSchema));
export const EXTRA_SLUGS = Object.freeze(Object.fromEntries(EXTRA_READ_TOOLS.map((entry) => [entry.name, entry.slug])));
export const EXTRA_ALLOWLIST = Object.freeze(Object.fromEntries(EXTRA_READ_TOOLS.map((entry) => [entry.name, entry.allow])));
export const EXTRA_CONNECTOR_IDS = Object.freeze(Object.fromEntries(EXTRA_READ_TOOLS.map((entry) => [entry.name, entry.connector])));

const SEARCH_NAME = /search|find_/;
const READ_NAME = /get|read|download|values_get|fetch/;

/** Connectors whose published actions can search must also be able to open a result. */
export function connectorsMissingRead(metadata) {
  const missing = [];
  for (const toolkit of Object.values(metadata || {})) {
    if (toolkit.authType === "system" || toolkit.catalogVisible === false) continue;
    const reads = toolkit.readActions || [];
    const searches = reads.filter((name) => SEARCH_NAME.test(name));
    if (!searches.length) continue;
    const opens = reads.filter((name) => READ_NAME.test(name) && !SEARCH_NAME.test(name));
    if (!opens.length) missing.push(toolkit.id);
  }
  return missing;
}
