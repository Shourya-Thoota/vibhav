// Which connector tools may run at once, and which need the person's approval (2026-11-28).
//
// Every connector tool has one of three risk levels:
//   read         reads only. It runs at once, with no card.
//   write        creates or changes the person's own data. It prepares an approval card showing the exact target and content, and nothing
//                changes until they approve it.
//   destructive  deletes, sends something to other people, moves money or changes permissions. It always asks, on a card that says what
//                will happen and cannot be undone, and the approval must state that this card was confirmed (it can never be approved
//                in bulk or by default).
//
// The list FAILS CLOSED: a tool is read only if it is named in READ_TOOLS below. A connector tool added anywhere else (the catalog, a new
// toolkit, the extra tools) and not listed here is treated as write, so it can never run without approval just because nobody classified it.
// Destructive tools are named in DESTRUCTIVE_TOOLS. Bulk operations count as destructive.

import { BATCH0_TOOLS, batch0Tool } from "./batch-0-tools.js";

export const RISK_LEVELS = Object.freeze(["read", "write", "destructive"]);

/** Every connector tool that only reads. Nothing else runs without an approval card. */
export const READ_TOOLS = Object.freeze(new Set([
  // Built-in services offered next to the connectors.
  "weather", "weather_get_current", "weather_get_forecast", "web_search", "web_search_query",
  // GitHub and GitLab
  "find_repository", "read_file_contents", "github_get_file", "github_get_repo", "github_list_issues", "github_list_pull_requests",
  "github_list_repositories", "github_search_code", "gitlab_get_issue", "gitlab_get_project", "gitlab_list_issues",
  // Google
  "gmail_get_message", "gmail_list_messages", "search_emails", "read_email",
  "google_calendar_list_events", "list_calendar_events",
  "google_docs_get_document", "read_google_doc",
  "google_drive_read_file", "google_drive_search",
  "google_sheets_get_info", "google_sheets_search", "google_sheets_values_get",
  "googleslides_get_presentation", "googletasks_list_task_lists", "googletasks_list_tasks",
  "youtube_get_my_channel", "youtube_list_playlists", "youtube_search",
  // Microsoft
  "outlook_get_message", "outlook_list_messages", "onedrive_read_file", "onedrive_search_files",
  // Notion, Slack
  "notion_get_page", "notion_query_database", "notion_search",
  "slack_list_channels", "slack_read_message", "slack_search_messages",
  // Project and file tools
  "airtable_get_record", "airtable_list_records",
  "asana_get_task", "asana_list_tasks", "asana_list_workspaces",
  "calendly_get_event", "calendly_get_user", "calendly_list_events",
  "clickup_get_task", "clickup_list_workspaces",
  "dropbox_list_folder", "dropbox_read_file", "dropbox_search",
  "figma_discover",
  "jira_get_issue", "jira_search_issues",
  "linear_get_issue", "linear_list_issues", "linear_list_projects",
  "todoist_get_task", "todoist_list_projects", "todoist_list_tasks",
  "trello_get_card", "trello_list_boards", "trello_search",
  "zoom_get_meeting", "zoom_list_meetings",
  // Batch 0 (2026-11-29; batch-0-tools.js). Shortcut
  "shortcut_list_projects", "shortcut_list_workflows", "shortcut_list_stories", "shortcut_search_stories", "shortcut_search", "shortcut_get_story",
  "shortcut_list_story_comment", "shortcut_list_epics", "shortcut_list_epics_paginated", "shortcut_list_members", "shortcut_list_members_slim",
  "shortcut_get_member",
  // Toggl Track
  "toggl_track_list_workspaces", "toggl_track_list_workspace_resources", "toggl_track_list_time_entries", "toggl_track_get_time_entry",
  "toggl_track_get_current_time_entry",
  // Clockify
  "clockify_get_currently_logged_in_user_info", "clockify_get_all_my_workspaces", "clockify_get_workspace_info", "clockify_get_time_entries",
  "clockify_get_time_entry", "clockify_get_projects", "clockify_get_project", "clockify_get_tasks", "clockify_get_tags", "clockify_get_clients",
  "clockify_filter_workspace_users",
  // Coda
  "coda_list_available_docs", "coda_get_info_about_a_doc", "coda_list_tables", "coda_get_a_table", "coda_list_columns", "coda_list_table_rows",
  "coda_get_a_row", "coda_get_mutation_status",
  // Raindrop.io
  "raindrop_list_collections", "raindrop_get_collection", "raindrop_list_bookmarks", "raindrop_get_bookmark", "raindrop_parse_url_metadata",
]));

/**
 * Writes listed by name, for the connector batches (2026-11-29). Listing them changes nothing about how they run, since an unlisted tool is a
 * write already; it makes every batch tool's level an explicit decision that the batch's test checks.
 */
export const WRITE_TOOLS = Object.freeze(new Set([
  "shortcut_create_story", "shortcut_update_story", "shortcut_create_story_comment", "shortcut_update_story_comment",
  "toggl_track_create_time_entry", "toggl_track_stop_time_entry", "toggl_track_update_time_entry", "toggl_track_create_project",
  "clockify_create_time_entry", "clockify_update_time_entry", "clockify_create_new_project", "clockify_create_task",
  "coda_upsert_rows",
  "raindrop_create_bookmark", "raindrop_update_bookmark", "raindrop_update_collection",
]));

// Batch 0's destructive tools: deletes, and every bulk change. Their card sentences live with the tools (batch-0-tools.js).
const BATCH0_DESTRUCTIVE = [
  "shortcut_delete_story", "shortcut_delete_multiple_stories", "shortcut_update_multiple_stories",
  "toggl_track_delete_time_entry",
  "clockify_delete_time_entry", "clockify_delete_user_time_entries", "clockify_update_time_entries",
  "coda_delete_row", "coda_delete_multiple_rows",
  "raindrop_delete_bookmark", "raindrop_create_bookmarks", "raindrop_update_bookmarks",
];

/** Tools that send to other people, delete, move money or change permissions. Each says why, for the approval card. */
export const DESTRUCTIVE_TOOLS = Object.freeze(new Map([
  ["gmail_send_email", "This sends an email to other people. It can't be unsent after you approve."],
  ["outlook_send_mail", "This sends an email to other people. It can't be unsent after you approve."],
  ["slack_post_message", "This posts a message other people in the channel will see."],
  ...BATCH0_DESTRUCTIVE.map((name) => [name, batch0Tool(name)?.reason]),
]));

/**
 * A sentence an approval card adds for a tool whose effect reaches past the person's own data without being destructive, such as a comment that
 * notifies a story's followers. Connector batches add their tools here.
 */
export const PREVIEW_NOTES = Object.freeze(new Map(BATCH0_TOOLS.filter((entry) => entry.note).map((entry) => [entry.name, entry.note])));
export const previewNote = (name) => PREVIEW_NOTES.get(String(name ?? "")) ?? null;

/** The risk level of a connector tool: read only if listed as read; destructive if listed so; otherwise write. */
export function toolRisk(name) {
  const tool = String(name ?? "");
  if (READ_TOOLS.has(tool)) return "read";
  if (DESTRUCTIVE_TOOLS.has(tool)) return "destructive";
  return "write";
}

/** Whether a connector tool needs an approval card before it runs (everything not explicitly read). */
export const requiresApproval = (name) => toolRisk(name) !== "read";

/** The sentence a destructive card shows under its title, or null for other levels. */
export const destructiveReason = (name) => DESTRUCTIVE_TOOLS.get(String(name ?? "")) ?? null;
