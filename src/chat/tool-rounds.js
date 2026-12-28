// One chat turn may chain several connector steps (search, then read, then another read).
// Independent reads in the same step run together. Writes, approvals, memory, and
// image or document generation stay one at a time.
import { isApprovalGatedTool } from "../connectors/service.js";

export const MAX_TOOL_ROUNDS = 6;

const EXCLUSIVE = new Set(["generate_image", "generate_document", "save_memory"]);

export function isParallelTool(name) {
  return !isApprovalGatedTool(name) && !EXCLUSIVE.has(name);
}

const FILE_LABEL = (args) => {
  const name = String(args?.fileName || args?.name || args?.title || args?.path || "").trim();
  return name ? `Reading "${name.slice(0, 160)}"...` : "";
};

const LABELS = Object.freeze({
  google_drive_search: "Searching Google Drive...",
  google_drive_read_file: "Reading a Google Drive file...",
  gmail_list_messages: "Searching Gmail...",
  search_emails: "Searching Gmail...",
  gmail_get_message: "Reading a Gmail message...",
  read_email: "Reading a Gmail message...",
  google_calendar_list_events: "Checking Google Calendar...",
  list_calendar_events: "Checking Google Calendar...",
  read_google_doc: "Reading a Google Doc...",
  google_docs_get_document: "Reading a Google Doc...",
  google_sheets_search: "Searching Google Sheets...",
  google_sheets_values_get: "Reading a Google Sheet...",
  web_search: "Searching the web...",
  weather: "Checking the weather...",
  notion_search: "Searching Notion...",
  notion_get_page: "Reading a Notion page...",
  github_search_code: "Searching GitHub...",
  github_get_file: "Reading a GitHub file...",
  slack_search_messages: "Searching Slack...",
  slack_read_message: "Reading a Slack message...",
  outlook_list_messages: "Searching Outlook...",
  outlook_get_message: "Reading an Outlook message...",
  onedrive_search_files: "Searching OneDrive...",
  onedrive_read_file: "Reading a OneDrive file...",
  linear_list_issues: "Searching Linear...",
  linear_get_issue: "Reading a Linear issue...",
  jira_search_issues: "Searching Jira...",
  jira_get_issue: "Reading a Jira issue...",
  dropbox_search: "Searching Dropbox...",
  dropbox_read_file: "Reading a Dropbox file...",
  gitlab_list_issues: "Searching GitLab...",
  gitlab_get_issue: "Reading a GitLab issue...",
});

/** A short status line for the page. It names the service and the file, never a raw tool id. */
export function toolActivityLabel(toolCall) {
  const name = toolCall?.name;
  const file = FILE_LABEL(toolCall?.arguments);
  if (file && /read_file|get_file|download/.test(String(name))) return file;
  return LABELS[name] || null;
}

export async function executeToolBatch(calls, executeOne, onStatus) {
  const list = Array.isArray(calls) ? calls : [];
  if (!list.length) return [];
  const parallel = list.length > 1 && list.every((call) => isParallelTool(call.name));
  if (parallel) {
    for (const call of list) onStatus?.(call);
    const settled = await Promise.allSettled(list.map((call) => executeOne(call)));
    return settled.map((item) => (item.status === "fulfilled"
      ? item.value
      : { kind: "connector_error", content: "That read failed before it returned anything." }));
  }
  const results = [];
  for (const call of list) {
    onStatus?.(call);
    results.push(await executeOne(call));
  }
  return results;
}

/**
 * Test driver for search -> read -> read -> answer. The chat route uses the same
 * batch helper and the same round cap.
 */
export async function chainToolRounds({ maxRounds = MAX_TOOL_ROUNDS, nextModel, execute, onStatus } = {}) {
  const transcript = [];
  let response = await nextModel(transcript, { tools: true });
  for (let step = 0; step < maxRounds; step += 1) {
    const calls = response?.calls || [];
    if (!calls.length) return { answer: response?.answer ?? "", rounds: step, transcript };
    const results = await executeToolBatch(calls, execute, (call) => onStatus?.(toolActivityLabel(call), call));
    transcript.push({ calls, results });
    response = await nextModel(transcript, { tools: true });
  }
  if (response?.calls?.length) response = await nextModel(transcript, { tools: false });
  return { answer: response?.answer ?? "", rounds: transcript.length, transcript };
}
