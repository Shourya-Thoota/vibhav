// Which connectors' tools a chat turn carries (2026-11-26).
//
// Every connector's schemas sent on every turn would grow with each connector a person adds, and the schemas go with every model call. A
// turn now carries the tools of:
//   1. the connectors the person @-mentioned (the existing explicit choice, unchanged), else
//   2. the connectors named in the message ("my Notion pages", "in Slack", "my inbox"), and
//   3. one small discovery tool, load_connector_tools, listing the person's other enabled connectors by id, so the model can load one
//      more when the request needs it (one connector per call; it runs nothing outside VibhavGPT).
// Only enabled connectors are ever loaded; the id the model names is checked against the person's own enabled connectors again.

export const LOAD_CONNECTOR_TOOL = "load_connector_tools";

// The words that name a connector in a message. Product names, plus a few unambiguous everyday words for the mail and calendar services.
const NAMED = Object.freeze({
  github: /\bgit ?hub\b/i,
  gitlab: /\bgit ?lab\b/i,
  gmail: /\bg ?mail\b|\binbox\b|\be-?mails?\b/i,
  googledrive: /\b(?:google )?drive\b/i,
  googlecalendar: /\b(?:google )?calendar\b/i,
  googledocs: /\bgoogle docs?\b|\bgdocs?\b/i,
  googlesheets: /\b(?:google )?sheets?\b|\bspreadsheets?\b/i,
  googleslides: /\b(?:google )?slides\b/i,
  googletasks: /\bgoogle tasks\b/i,
  notion: /\bnotion\b/i,
  slack: /\bslack\b/i,
  outlook: /\boutlook\b|\be-?mails?\b/i,
  one_drive: /\bone ?drive\b/i,
  linear: /\blinear\b(?! (?:algebra|regression|equation|function|scale|time))/i,
  jira: /\bjira\b/i,
  trello: /\btrello\b/i,
  dropbox: /\bdropbox\b/i,
  airtable: /\bairtable\b/i,
  asana: /\basana\b/i,
  todoist: /\btodoist\b/i,
  calendly: /\bcalendly\b/i,
  figma: /\bfigma\b/i,
  zoom: /\bzoom (?:meeting|call|recording)s?\b|\b(?:in|on|from) zoom\b|\bmy zoom\b/i,
  clickup: /\bclick ?up\b/i,
  youtube: /\byou ?tube\b/i,
  // Batch 0. "Shortcut", "coda" and "raindrop" are everyday words, so only phrasings that mean the service count; a keyboard shortcut does not.
  shortcut: /\bshortcut (?:stor(?:y|ies)|epics?|projects?|workspace|tickets?|iterations?|board)\b|\b(?:in|on|from|to) shortcut\b(?! (?:key|keys|for)\b)/i,
  toggl_track: /\btoggl(?: track)?\b/i,
  clockify: /\bclockify\b/i,
  coda: /\bcoda(?:\.io)? (?:docs?|tables?|rows?|pages?)\b|\b(?:in|on|from|to) coda\b|\bcoda\.io\b|\bmy coda\b/i,
  raindrop: /\braindrop\.io\b|\braindrop (?:bookmarks?|collections?)\b|\b(?:in|on|from|to) raindrop\b|\bmy raindrop\b/i,
});

/** Connector ids named in a message, among those given. */
export function connectorsNamedIn(message, candidates = []) {
  const text = String(message ?? "");
  const outlook = /\boutlook\b/i.test(text);
  const gmail = /\bg ?mail\b/i.test(text);
  return candidates.filter(id => {
    if (id === "gmail" && outlook && !gmail) return false;
    if (id === "outlook" && gmail && !outlook) return false;
    if (id === "googlecalendar" && outlook && !/\bgoogle calendar\b/i.test(text)) return false;
    if (id === "googledrive" && /\bone drive\b/i.test(text) && !/\bgoogle drive\b/i.test(text)) return false;
    return NAMED[id]?.test(text);
  });
}

/**
 * The turn's starting connectors: the @-mentioned ones when there are any, else those named in the message. `enabled` is the person's
 * enabled connector ids. Returns { loaded, discoverable }: what is loaded now, and what the discovery tool may still load.
 */
export function turnConnectors({ message = "", selected = [], enabled = [] } = {}) {
  const enabledSet = new Set(enabled);
  const loaded = selected.length ? selected.filter((id) => enabledSet.has(id)) : connectorsNamedIn(message, enabled);
  // An explicit @ choice is respected as the whole set: nothing else is offered for discovery.
  const named = connectorsNamedIn(message, Object.keys(NAMED));
  const discoverable = selected.length || (named.length && !loaded.length) ? [] : enabled.filter(id =>
    !loaded.includes(id) && !(id === "gmail" && named.includes("outlook")) &&
    !(id === "outlook" && named.includes("gmail")));
  return { loaded, discoverable };
}

/** The discovery tool's schema: one enum of connector ids, kept as small as the list allows. */
export function loadConnectorToolSchema(discoverable, names = {}) {
  return {
    type: "function",
    function: {
      name: LOAD_CONNECTOR_TOOL,
      description: `Load the tools for one of the user's connected services when the request needs it: ${discoverable.map((id) => `${id} (${names[id] ?? id})`).join(", ")}.`,
      parameters: {
        type: "object",
        properties: { connector: { type: "string", enum: discoverable, description: "Connector id." } },
        required: ["connector"],
        additionalProperties: false,
      },
    },
  };
}
