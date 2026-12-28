const PLAIN_SERVICE_NAMES = Object.freeze({
  google_workspace: "Google Workspace",
  gmail: "Gmail",
  googledrive: "Google Drive",
  googlecalendar: "Google Calendar",
  googledocs: "Google Docs",
  googlesheets: "Google Sheets",
  googleslides: "Google Slides",
  googletasks: "Google Tasks",
  github: "GitHub",
  gitlab: "GitLab",
  notion: "Notion",
  slack: "Slack",
  microsoft: "Microsoft 365",
  outlook: "Outlook",
  one_drive: "OneDrive",
  linear: "Linear",
  jira: "Jira",
  trello: "Trello",
  dropbox: "Dropbox",
  airtable: "Airtable",
  asana: "Asana",
  todoist: "Todoist",
  calendly: "Calendly",
  figma: "Figma",
  zoom: "Zoom",
  clickup: "ClickUp",
  youtube: "YouTube",
  shortcut: "Shortcut",
  toggl_track: "Toggl Track",
  clockify: "Clockify",
  coda: "Coda",
  raindrop: "Raindrop.io",
  weather: "Weather",
  web_search: "Web Search",
});

export const STATUS_FILTERS = Object.freeze([
  { id: "all", label: "All" },
  { id: "connected", label: "Connected" },
  { id: "not_connected", label: "Not connected" },
  { id: "needs_permissions", label: "Needs permissions" },
]);

export { PLAIN_SERVICE_NAMES };

/**
 * Connected accounts that are missing an advertised app or a listed feature.
 * Unverified scope evidence is not the same as a missing permission.
 */
export function connectorNeedsPermissions(connector) {
  if (!connector || connector.status !== "connected") return false;
  const missing = Array.isArray(connector.missingApps) && connector.missingApps.length > 0;
  const unavailable = Array.isArray(connector.unavailableFeatures) && connector.unavailableFeatures.length > 0;
  return missing || unavailable;
}

export function connectorMatchesDirectoryFilters(connector, { query = "", statusFilter = "all", categoryFilter = "all" } = {}) {
  if (!connector) return false;
  const q = String(query || "").trim().toLowerCase();
  if (q) {
    const plain = (PLAIN_SERVICE_NAMES[connector.id] || "").toLowerCase();
    const name = (connector.name || "").toLowerCase();
    const desc = (connector.description || "").toLowerCase();
    const id = String(connector.id || "").toLowerCase();
    if (!plain.includes(q) && !name.includes(q) && !desc.includes(q) && !id.includes(q)) return false;
  }
  if (statusFilter === "connected" && connector.status !== "connected") return false;
  if (statusFilter === "not_connected" && connector.status === "connected") return false;
  if (statusFilter === "needs_permissions" && !connectorNeedsPermissions(connector)) return false;
  if (categoryFilter !== "all" && connector.category !== categoryFilter) return false;
  return true;
}

/**
 * The status filters worth offering right now: "All", the one already chosen (so the control never shows a value it does not
 * list), and every other filter that would show at least one connector with the current search. A filter that returns nothing
 * is not offered, so there is no "Needs permissions" with nothing behind it.
 */
export function availableStatusFilters(connectors, { query = "", selected = "all" } = {}) {
  return STATUS_FILTERS.filter((option) => option.id === "all" || option.id === selected
    || connectors.some((connector) => connectorMatchesDirectoryFilters(connector, { query, statusFilter: option.id })));
}

/** What a connector without a category is listed under. */
export const OTHER_CATEGORY = "Other";

/**
 * The directory as it is listed: "Connected" first (only if any connector is), then one group per category in the order the
 * directory gives them. A connected connector is listed once, under "Connected".
 */
export function groupConnectors(connectors) {
  const groups = [];
  const connected = connectors.filter((connector) => connector.status === "connected");
  if (connected.length) groups.push({ id: "connected", title: "Connected", items: connected });
  const byCategory = new Map();
  for (const connector of connectors) {
    if (connector.status === "connected") continue;
    const title = connector.category || OTHER_CATEGORY;
    if (!byCategory.has(title)) byCategory.set(title, []);
    byCategory.get(title).push(connector);
  }
  for (const [title, items] of byCategory) groups.push({ id: `category-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`, title, items });
  return groups;
}

export function directoryResultLabel(matchCount, directoryCount, filtered) {
  if (filtered) return `${matchCount} of ${directoryCount} connectors match`;
  return `${directoryCount} ${directoryCount === 1 ? "connector" : "connectors"}`;
}

// ---- The directory with planned connectors (2026-11-26) ----------------------------------------------------------------------------------

/**
 * Every category a connector can be listed under, in the order the filter row shows them. The server's connectors and the planned list
 * (planned-connectors.js) both use these names; the tests reject any other.
 */
export const CONNECTOR_CATEGORIES = Object.freeze([
  "Productivity", "Communication", "Developer", "Knowledge", "Project management", "Design", "Data & Analytics", "CRM & Sales",
  "Marketing", "Customer support", "Finance", "E-commerce", "HR & Recruiting", "Scheduling", "Storage", "Media", "Utilities",
]);

/** Available connectors (the server's, which can be connected) or planned ones (listed for what is coming, never connectable). */
export const AVAILABILITY_FILTERS = Object.freeze([
  { id: "available", label: "Available" },
  { id: "planned", label: "Planned" },
]);

/** Search by what people call a service, its id, its description or its category. */
export function connectorMatchesQuery(connector, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  const fields = [PLAIN_SERVICE_NAMES[connector.id], connector.name, connector.description, connector.id, connector.category];
  return fields.some((value) => String(value || "").toLowerCase().includes(q));
}

/**
 * The connectors one view of the directory shows: the available ones (the server's list, filtered by status) or the planned ones (status
 * filters do not apply; none is connected), then narrowed by the search and the category.
 */
export function directoryView({ available = [], planned = [], availability = "available", query = "", statusFilter = "all", categoryFilter = "all" } = {}) {
  if (availability === "planned") {
    return planned.filter((connector) => connectorMatchesQuery(connector, query) && (categoryFilter === "all" || connector.category === categoryFilter));
  }
  return available.filter((connector) => connectorMatchesQuery(connector, query) && connectorMatchesDirectoryFilters(connector, { statusFilter, categoryFilter }));
}

/**
 * The category filters to offer for a view: "All" with its count, then each category that has at least one connector for the current
 * search and status, with its count, in CONNECTOR_CATEGORIES order (any other category the server sends comes after, so nothing is hidden).
 * The chosen category is always offered, even at zero, so the control never shows a value it does not list.
 */
export function categoryChoices({ available = [], planned = [], availability = "available", query = "", statusFilter = "all", selected = "all" } = {}) {
  const inView = directoryView({ available, planned, availability, query, statusFilter, categoryFilter: "all" });
  const counts = new Map();
  for (const connector of inView) {
    const category = connector.category || OTHER_CATEGORY;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const known = CONNECTOR_CATEGORIES.filter((category) => counts.has(category) || category === selected);
  const others = [...counts.keys()].filter((category) => !CONNECTOR_CATEGORIES.includes(category)).sort();
  return [
    { id: "all", label: "All", count: inView.length },
    ...[...known, ...others].map((category) => ({ id: category, label: category, count: counts.get(category) ?? 0 })),
  ];
}

/** One of the theme's five accent tints (0 to 4) for a planned connector's monogram, stable for its id. */
export function monogramTone(id) {
  let hash = 0;
  for (const char of String(id || "")) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 5;
}
