// Words for the Extensions surfaces: what a tool does in plain language, what each connector category holds, and which kind of
// skill a skill is. Pure functions, shared by the marketplace, the detail panel, the skill editor and their tests.

import { PLAIN_SERVICE_NAMES, connectorNeedsPermissions } from "./connector-directory.js";

// Tool names carry their service as a prefix (gmail_send_email, google_drive_search, toggl_track_list_time_entries). The prefix is
// the connector's own name, so a label without it reads as the action alone.
const PREFIXES = [
  "google_drive", "google_docs", "google_sheets", "googleslides", "googletasks", "toggl_track", "onedrive", "github", "gitlab", "gmail",
  "notion", "slack", "outlook", "linear", "jira", "trello", "dropbox", "airtable", "asana", "todoist", "calendly", "figma", "zoom",
  "clickup", "youtube", "shortcut", "clockify", "coda", "raindrop",
];

const WORD_FIXES = { id: "ID", url: "URL", dm: "DM", ids: "IDs", api: "API", pr: "PR" };

/** "github_list_pull_requests" → "List pull requests"; "read_google_doc" → "Read Google doc". Never empty. */
export function toolLabel(name = "") {
  let text = String(name).toLowerCase();
  for (const prefix of PREFIXES) {
    if (text.startsWith(prefix + "_") && text.length > prefix.length + 1) { text = text.slice(prefix.length + 1); break; }
  }
  const words = text.split(/[_\s]+/).filter(Boolean).map((word) => WORD_FIXES[word] ?? word);
  if (!words.length) return String(name) || "Tool";
  const label = words.join(" ").replace(/\bgoogle\b/g, "Google");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The first sentence of a tool's description, which is written for the model; the rest is guidance the reader does not need. */
export function toolSummary(description = "") {
  const text = String(description).replace(/\s+/g, " ").trim();
  const match = /^(.+?[.!?])(\s|$)/.exec(text);
  return (match ? match[1] : text).slice(0, 220);
}

/** How a tool runs: a read happens on its own; a write or a destructive action asks first (tool-risk.js on the server). */
export function toolKind(tool) {
  if (!tool) return "read";
  if (tool.risk === "destructive" || tool.warning) return "destructive";
  return tool.confirmation || tool.risk === "write" ? "write" : "read";
}

/** Reads first, then actions that ask; each in the server's order. */
export function groupTools(tools = []) {
  const reads = tools.filter((tool) => toolKind(tool) === "read");
  const actions = tools.filter((tool) => toolKind(tool) !== "read");
  return { reads, actions };
}

/** A short line under each category heading in the marketplace. Every category the directory uses has one. */
export const CATEGORY_NOTES = Object.freeze({
  Productivity: "Files, documents, calendars and tasks.",
  Communication: "Mail, chat and meetings.",
  Developer: "Code, issues and pull requests.",
  Knowledge: "Notes, wikis, bookmarks and video.",
  "Project management": "Stories, epics and boards.",
  Design: "Design files and projects.",
  "Data & Analytics": "Databases, product analytics and reporting.",
  "CRM & Sales": "Contacts, deals and pipelines.",
  Marketing: "Campaigns, audiences and email marketing.",
  "Customer support": "Tickets, conversations and help centers.",
  Finance: "Payments, invoices and accounting.",
  "E-commerce": "Stores, orders and products.",
  "HR & Recruiting": "People, hiring and payroll.",
  Scheduling: "Bookings and availability.",
  Storage: "Cloud files and backups.",
  Media: "Video, audio and images.",
  Utilities: "Built into VibhavOS. Always available.",
});

export const displayServiceName = (connector) => (connector ? PLAIN_SERVICE_NAMES[connector.id] || connector.name || connector.id : "");

/** Where a skill belongs in the library, from what it does. */
export function skillCategory(skill) {
  if (["duplicates", "table"].includes(skill?.settings?.action)) return "Data";
  if (skill?.settings?.action === "outline") return "Documents";
  if (skill?.settings?.action === "sources") return "Research";
  if (skill?.settings?.action === "metrics") return "Writing";
  if (skill?.settings?.action === "checklist") return "Productivity";
  if (skill?.settings?.research) return "Research";
  if (skill?.requiredTools?.length || skill?.requiredConnectors?.length) return "Connected workflows";
  if (skill?.imageStyle) return "Images";
  if (skill?.resources?.length) return "Reference material";
  if (/report|brief|docx|pdf|document/i.test(skill?.name || "")) return "Documents";
  return "Instructions";
}

/** A version as people write it: "v1.3", never "vv1.3". */
export const versionLabel = (version) => (version ? (/^v/i.test(version) ? version : `v${version}`) : "");

/** "Dec 10" this year, "Dec 10, 2025" otherwise; "" for anything that is not a date. */
export function shortDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
}

/** "Dec 10, 2026, 3:20 PM": a revision's own timestamp, in full. */
export function fullDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  return bytes < 1024 ? `${bytes} B` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Search across a connector's names, description, category and tools, so "pull requests" finds GitHub. */
export function connectorSearchText(connector) {
  return [
    displayServiceName(connector), connector?.name, connector?.id, connector?.description, connector?.category,
    ...(connector?.tools || []).flatMap((tool) => [toolLabel(tool.name), toolSummary(tool.description)]),
  ].join(" ").toLowerCase();
}

/** Search across a skill's name, description, triggers, category and the services it works with. */
export function skillSearchText(skill) {
  return [
    skill?.name, skill?.description, skill?.category ?? skillCategory(skill), ...(skill?.triggers || []),
    ...(skill?.requiredConnectors || []).map((id) => PLAIN_SERVICE_NAMES[id] || id),
  ].join(" ").toLowerCase();
}

/** Every word of the query must appear somewhere: "github issues" finds GitHub's issue tools. */
export function matchesQuery(text, query) {
  const words = String(query || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
  return words.every((word) => text.includes(word));
}

/** What a connector's state is, in words, and which tone it is drawn in. Shared by the card, the installed list and this panel. */
export function connectorState(connector) {
  if (!connector) return { tone: "off", label: "" };
  if (connector.availability === "planned") return { tone: "off", label: "Planned" };
  const system = connector.authType === "system" || isSystemConnector(connector);
  switch (connector.status) {
    case "connected":
      if (connectorNeedsPermissions(connector)) return { tone: "warn", label: "Needs permissions" };
      if (!connector.enabled) return { tone: "off", label: "Turned off" };
      return { tone: "ok", label: system ? "Built in" : "Connected" };
    case "needs_reconnect": return { tone: "warn", label: "Needs reconnecting" };
    case "verification_required": return { tone: "warn", label: "Verification required" };
    case "pending_auth": return { tone: "warn", label: "Waiting for authorization" };
    case "configuration_required": return { tone: "off", label: "Setup required" };
    default: return { tone: "off", label: "Not connected" };
  }
}

/** Weather and web search: built in, configured by the owner, with no account to connect or disconnect. */
export const isSystemConnector = (connector) => Boolean(connector?.configured && ["weather", "web_search"].includes(connector.id));
