// VibhavGPT Auto-Browser rules, used by both the side panel and the API so the two enforce the same thing: what a page picture may
// contain, what an action may look like, and which actions need the person's approval. Pure functions: no DOM, browser APIs or network.

export const AGENT_LIMITS = Object.freeze({
  maxSteps: 15,
  goalChars: 1000,
  urlChars: 2048,
  titleChars: 200,
  textChars: 6000,
  elements: 120,
  tagChars: 30,
  nameChars: 120,
  placeholderChars: 80,
  hrefChars: 300,
  options: 20,
  optionChars: 80,
  typeChars: 2000,
  selectChars: 200,
  reasonChars: 300,
  summaryChars: 1000,
  outcomeChars: 1500,
  minWaitMs: 100,
  maxWaitMs: 5000,
  maxScrollPx: 3000,
  defaultScrollPx: 600,
  planSteps: 6,
  planSensitive: 5,
  planLineChars: 200,
  queryChars: 200,
});

export const ACTIONS = Object.freeze(["click", "hover", "type", "select", "scroll", "navigate", "wait", "extract", "done"]);
// What "ask for everything" covers: whatever does something in the browser. Waiting and reading change nothing.
export const ACTING = new Set(["click", "hover", "type", "select", "scroll", "navigate"]);
// smart: ask before sensitive actions. ask: before every action. full: never (the person turns it on with a warning).
export const APPROVAL_MODES = Object.freeze(["smart", "ask", "full"]);
const DIRECTIONS = ["up", "down", "left", "right"];

// A control or option named for money, messages, publishing, removal, or an account or security change.
export const SENSITIVE_VERBS = /\b(?:buy(?:s|ing)?|pay(?:s|ing|ment)?|check[\s-]?out|order(?:s|ing)?|purchase[sd]?|delet(?:e|es|ing)|remov(?:e|es|ing)|send(?:s|ing)?|post(?:s|ing)?|publish(?:es|ing)?|unpublish|transfer(?:s|ring)?|confirm(?:s|ing)?|submit(?:s|ting)?|(?:un)?subscribe|donate|withdraw|upgrade|downgrade|invite|deactivat(?:e|es|ing)|disabl(?:e|es|ing)|revok(?:e|es|ing)|reset(?:s|ting)?|destroy|wipe|erase|terminat(?:e|es|ing)|two[\s-]?factor|2fa|move\s+to\s+(?:the\s+)?(?:trash|bin)|(?:cancel|close)\s+(?:(?:my|the|this)\s+)?(?:account|subscription|plan|order|membership)|(?:change|update)\s+(?:(?:my|the)\s+)?(?:password|e-?mail|payment|billing)|leave\s+(?:team|workspace|organi[sz]ation))\b/i;

// Words in an address that do something just by being opened. Narrower than the list above: /posts and /orders are ordinary pages.
const SENSITIVE_ADDRESS = /\b(?:pay|checkout|purchase|delete|remove|destroy|deactivate|disable|revoke|send|publish|transfer|confirm|unsubscribe|logout|signout)\b/i;
function acts(address) {
  try {
    const url = new URL(address);
    return SENSITIVE_ADDRESS.test(decodeURIComponent(`${url.pathname} ${url.search}`).replace(/[^a-z0-9]+/gi, " "));
  } catch {
    return Boolean(address);
  }
}

// Fields whose contents are never read and never typed into, whatever the page calls them.
export const SENSITIVE_FIELD = /passw(?:or)?d|passcode|passphrase|\bpwd\b|card[\s_-]*(?:number|num\b|no\b)|credit[\s_-]*card|\bcc[\s_-]*(?:num|number|csc|exp|name)|cvv|cvc|\bcsc\b|security[\s_-]*code|expir(?:y|ation|es)|\bssn\b|social[\s_-]*security|\biban\b|routing[\s_-]*(?:number|num)|account[\s_-]*(?:number|num)|one[\s_-]*time|\botp\b|verification[\s_-]*code|\bpin\b|secret|api[\s_-]*key|\btoken\b/i;
export const SENSITIVE_AUTOCOMPLETE = /(?:^|\s)(?:cc-[a-z-]+|current-password|new-password|one-time-code)(?:\s|$)/i;

const SECRET_PARAM = /token|key|secret|auth|code|session|\bsid\b|passw|sig|email|otp|jwt|credential/i;

function luhn(digits) {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 && (digit *= 2) > 9) digit -= 9;
    sum += digit;
  }
  return sum % 10 === 0;
}

/** Card and government ID numbers shown as ordinary page text are hidden too. */
export function redactText(value) {
  return String(value ?? "")
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, (match) => (luhn(match.replace(/\D/g, "")) ? "[card number hidden]" : match))
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[ID number hidden]");
}

export function hostOf(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname.toLowerCase() : "";
  } catch {
    return "";
  }
}

// A New Tab, another of the browser's own pages, or the extension store: the browser never lets an extension read these. Auto-Browse
// sends an empty picture with this address instead, and the one thing to do from there is open a website.
export const NEW_TAB = "about:newtab";
export const isNewTab = (snapshot) => snapshot?.url === NEW_TAB;
export const newTabSnapshot = (snapshotId) => ({ snapshotId, url: NEW_TAB, title: "", text: "", elements: [], truncated: false });

/** Whether an extension is kept out of this address whatever access it has: anything but a web page, and the extension stores. */
export function isRestrictedAddress(value) {
  const host = hostOf(value);
  if (!host) return true;
  const { pathname } = new URL(value);
  return host === "chromewebstore.google.com" || (host === "chrome.google.com" && pathname.startsWith("/webstore"))
    || (host === "microsoftedge.microsoft.com" && pathname.startsWith("/addons"));
}

// Shortcuts that redirect to another host. Access is granted a host at a time, so each is swapped for the address it stands for.
const SHORTCUTS = {
  "docs.new": "https://docs.google.com/document/create",
  "sheets.new": "https://docs.google.com/spreadsheets/create",
  "slides.new": "https://docs.google.com/presentation/create",
  "forms.new": "https://docs.google.com/forms/create",
};
const unshortened = (url) => (url.pathname === "/" && SHORTCUTS[url.hostname] ? new URL(SHORTCUTS[url.hostname]) : url);

/** The website a task starting on a blank tab opens first: an https address, or null when there is nothing safe to open. */
export function startAddress(value) {
  if (typeof value !== "string" || value.length > AGENT_LIMITS.urlChars || !hostOf(value)) return null;
  const url = new URL(value);
  if (url.username || url.password) return null;
  url.protocol = "https:";
  return isRestrictedAddress(url.href) ? null : unshortened(url).href;
}

// The person approves the start address with the plan, so opening it from a blank tab does not count as leaving for another site.
export const pageForApproval = (snapshot, start) => (isNewTab(snapshot) && start ? { ...snapshot, url: start } : snapshot);

// The access to ask for so a page at this address can be read. Chrome accepts only a pattern that fits one entry of the manifest's
// optional_host_permissions, so each names one scheme and never "*://". An http page also asks for https, where it is often sent.
export function siteAccess(address) {
  const { protocol, hostname } = new URL(address);
  return protocol === "http:" ? [`http://${hostname}/*`, `https://${hostname}/*`] : [`https://${hostname}/*`];
}

/** A web address with sign-in details, fragment and secret-looking query values removed. Anything but http(s) gives "". */
export function safeUrl(value, limit = AGENT_LIMITS.urlChars) {
  if (!hostOf(value)) return "";
  const url = new URL(value);
  url.username = "";
  url.password = "";
  url.hash = "";
  for (const name of new Set(url.searchParams.keys())) {
    if (SECRET_PARAM.test(name) || url.searchParams.getAll(name).some((item) => item.length > 100)) url.searchParams.set(name, "hidden");
  }
  return url.href.slice(0, limit);
}

const oneLine = (value, limit) => redactText(value).replace(/\s+/g, " ").trim().slice(0, limit).trimEnd();
const lines = (value, limit) => redactText(value).replace(/[^\S\n]+/g, " ").replace(/ ?\n[ \n]*/g, "\n").trim().slice(0, limit).trimEnd();
const whole = (value) => (Number.isFinite(value) ? Math.max(-100_000, Math.min(100_000, Math.round(value))) : 0);
const FIELD_TAGS = new Set(["input", "textarea", "select"]);

/**
 * The bounded picture of a page that leaves the browser. Built from the page helper's output in the side panel, and applied again by
 * the API. Element order is kept, so index N always means the same element.
 */
export function sanitizeSnapshot(raw) {
  const limits = AGENT_LIMITS;
  const source = Array.isArray(raw?.elements) ? raw.elements : [];
  const elements = source.slice(0, limits.elements).map((element, position) => {
    const tag = oneLine(element?.tag, limits.tagChars).toLowerCase();
    const name = oneLine(element?.name, limits.nameChars);
    const placeholder = oneLine(element?.placeholder, limits.placeholderChars);
    const isField = element?.typeable === true || FIELD_TAGS.has(tag);
    const sensitive = element?.sensitive === true
      || (isField && !["button", "submit", "reset", "image"].includes(element?.type) && SENSITIVE_FIELD.test(`${name} ${placeholder}`));
    const out = {
      index: position + 1,
      tag,
      role: oneLine(element?.role, limits.tagChars),
      name,
      placeholder,
      type: oneLine(element?.type, limits.tagChars),
      bbox: { x: whole(element?.bbox?.x), y: whole(element?.bbox?.y), width: whole(element?.bbox?.width), height: whole(element?.bbox?.height) },
      inForm: element?.inForm === true,
      submits: element?.submits === true,
      typeable: element?.typeable === true && !sensitive,
      sensitive,
      disabled: element?.disabled === true,
    };
    if (sensitive) return out;
    const href = safeUrl(element?.href, limits.hrefChars);
    if (href) out.href = href;
    if (element?.newTab === true) out.newTab = true;
    if (element?.popup === true) out.popup = true;
    if (Array.isArray(element?.options)) out.options = element.options.slice(0, limits.options).map((option) => oneLine(option, limits.optionChars));
    if (typeof element?.selected === "string") out.selected = oneLine(element.selected, limits.optionChars);
    if (typeof element?.checked === "boolean") out.checked = element.checked;
    if (typeof element?.filled === "boolean") out.filled = element.filled;
    return out;
  });
  return {
    snapshotId: String(raw?.snapshotId ?? "").slice(0, 64),
    url: raw?.url === NEW_TAB ? NEW_TAB : safeUrl(raw?.url),
    title: oneLine(raw?.title, limits.titleChars),
    text: lines(raw?.text, limits.textChars),
    elements,
    truncated: raw?.truncated === true || source.length > limits.elements || String(raw?.text ?? "").length > limits.textChars,
  };
}

export class AgentFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = "AgentFormatError";
  }
}
const invalid = (message) => { throw new AgentFormatError(message); };
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const onlyKeys = (value, allowed, what) => {
  if (!isObject(value)) invalid(`${what} must be an object.`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(`${what} has an unexpected field.`);
};
const text = (value, limit, what) => {
  if (typeof value !== "string" || value.length > limit) invalid(`${what} must be text of up to ${limit} characters.`);
  return value;
};
const flag = (value, what) => { if (typeof value !== "boolean") invalid(`${what} must be true or false.`); };

const SNAPSHOT_KEYS = ["snapshotId", "url", "title", "text", "elements", "truncated"];
const ELEMENT_KEYS = ["index", "tag", "role", "name", "placeholder", "type", "bbox", "inForm", "submits", "typeable", "sensitive", "disabled", "href", "newTab", "popup", "options", "selected", "checked", "filled"];

/** Strict check of a page picture received by the API: unknown fields, wrong types and oversize values are refused. */
export function parseSnapshot(raw) {
  const limits = AGENT_LIMITS;
  onlyKeys(raw, SNAPSHOT_KEYS, "snapshot");
  text(raw.snapshotId, 64, "snapshotId");
  text(raw.url, limits.urlChars, "url");
  if (raw.url === NEW_TAB) {
    if (raw.title || raw.text || raw.elements?.length) invalid("A blank tab has nothing on it.");
  } else if (!hostOf(raw.url)) invalid("Only http and https pages can be browsed.");
  text(raw.title, limits.titleChars, "title");
  text(raw.text, limits.textChars, "text");
  flag(raw.truncated, "truncated");
  if (!Array.isArray(raw.elements) || raw.elements.length > limits.elements) invalid(`elements must be a list of up to ${limits.elements}.`);
  raw.elements.forEach((element, position) => {
    onlyKeys(element, ELEMENT_KEYS, "element");
    if (element.index !== position + 1) invalid("Elements must be numbered in order from 1.");
    for (const [key, limit] of [["tag", limits.tagChars], ["role", limits.tagChars], ["name", limits.nameChars], ["placeholder", limits.placeholderChars], ["type", limits.tagChars]]) text(element[key], limit, key);
    onlyKeys(element.bbox, ["x", "y", "width", "height"], "bbox");
    for (const key of ["x", "y", "width", "height"]) if (!Number.isInteger(element.bbox[key])) invalid("bbox values must be whole numbers.");
    for (const key of ["inForm", "submits", "typeable", "sensitive", "disabled"]) flag(element[key], key);
    for (const key of ["newTab", "popup", "checked", "filled"]) if (element[key] !== undefined) flag(element[key], key);
    if (element.href !== undefined) text(element.href, limits.hrefChars, "href");
    if (element.selected !== undefined) text(element.selected, limits.optionChars, "selected");
    if (element.options !== undefined) {
      if (!Array.isArray(element.options) || element.options.length > limits.options) invalid("options is too long.");
      for (const option of element.options) text(option, limits.optionChars, "option");
    }
  });
  return sanitizeSnapshot(raw);
}

const ACTION_KEYS = ["action", "targetIndex", "value", "amount", "clearFirst", "reason", "requiresApproval", "done", "summary"];
const absent = (value) => value === undefined || value === null || value === "";

/**
 * Strict check of one planned action against the page it was planned for. Returns every field, so both sides see one shape.
 * Throws AgentFormatError for anything that is not a single well-formed, allowed action.
 */
export function parseAction(raw, snapshot) {
  const limits = AGENT_LIMITS;
  onlyKeys(raw, ACTION_KEYS, "action");
  const { action } = raw;
  if (!ACTIONS.includes(action)) invalid("Unknown action.");
  if (isNewTab(snapshot) && !["navigate", "done"].includes(action)) invalid("From a blank tab, the only thing to do is open a website.");
  const out = { action, targetIndex: null, value: null, amount: null, clearFirst: false, reason: "", requiresApproval: false, done: action === "done", summary: null };
  if (!absent(raw.reason)) {
    if (typeof raw.reason !== "string") invalid("reason must be text.");
    out.reason = raw.reason.replace(/\s+/g, " ").trim().slice(0, limits.reasonChars);
  }
  if (!absent(raw.requiresApproval)) { flag(raw.requiresApproval, "requiresApproval"); out.requiresApproval = raw.requiresApproval; }
  if (!absent(raw.done) && raw.done !== out.done) invalid("done does not match the action.");
  if (!absent(raw.summary)) {
    if (typeof raw.summary !== "string") invalid("summary must be text.");
    out.summary = raw.summary.trim().slice(0, limits.summaryChars);
  }
  if (action === "done" && !out.summary) invalid("done needs a summary.");

  const targeted = ["click", "hover", "type", "select"].includes(action);
  if (targeted) {
    if (!Number.isInteger(raw.targetIndex)) invalid("This action needs a targetIndex.");
    const element = snapshot.elements[raw.targetIndex - 1];
    if (!element) invalid("targetIndex is not on this page.");
    if (element.disabled) invalid("That control is disabled.");
    if (["type", "select"].includes(action) && element.sensitive) invalid("Private fields are filled in by the person, never by VibhavGPT.");
    if (action === "type" && !element.typeable) invalid("That element does not take typing.");
    if (action === "select" && element.tag !== "select") invalid("That element is not a list of choices.");
    out.targetIndex = raw.targetIndex;
  } else if (!absent(raw.targetIndex)) {
    invalid("This action takes no targetIndex.");
  }

  if (action === "type") {
    if (!absent(raw.clearFirst)) { flag(raw.clearFirst, "clearFirst"); out.clearFirst = raw.clearFirst; }
    if (typeof raw.value !== "string" || (!raw.value && !out.clearFirst)) invalid("type needs a value.");
    out.value = text(raw.value, limits.typeChars, "value");
  } else if (raw.clearFirst === true) {
    invalid("clearFirst only applies to typing.");
  } else if (action === "select") {
    if (typeof raw.value !== "string" || !raw.value) invalid("select needs a value.");
    out.value = text(raw.value, limits.selectChars, "value");
  } else if (action === "scroll") {
    if (!DIRECTIONS.includes(raw.value)) invalid("scroll needs a direction.");
    out.value = raw.value;
    out.amount = absent(raw.amount) ? limits.defaultScrollPx : raw.amount;
    if (!Number.isInteger(out.amount) || out.amount < 1 || out.amount > limits.maxScrollPx) invalid("scroll amount is out of range.");
  } else if (action === "navigate") {
    if (typeof raw.value !== "string" || raw.value.length > limits.urlChars || !hostOf(raw.value)) invalid("navigate needs an http or https address.");
    const url = new URL(raw.value);
    if (url.username || url.password) invalid("Addresses with sign-in details are not opened.");
    out.value = unshortened(url).href;
  } else if (action === "wait") {
    out.amount = raw.amount;
    if (!Number.isInteger(out.amount) || out.amount < limits.minWaitMs || out.amount > limits.maxWaitMs) invalid("wait is out of range.");
  } else if (!absent(raw.value)) {
    invalid("This action takes no value.");
  }
  if (!["scroll", "wait"].includes(action) && !absent(raw.amount)) invalid("This action takes no amount.");
  return out;
}

// On a page about the account, its security or billing, a switched option or an edited field is a change to it.
const ACCOUNT_PAGE = /\b(?:settings|security|account|billing|password|two[\s-]?factor|2fa)\b/i;
function changesAccount(action, element, snapshot) {
  if (!element || !hostOf(snapshot.url) || !ACCOUNT_PAGE.test(`${new URL(snapshot.url).pathname} ${snapshot.title}`.replace(/[^a-z0-9]+/gi, " "))) return false;
  if (action.action === "select") return true;
  if (action.action === "type") return !/search|filter/i.test(`${element.type} ${element.role} ${element.name} ${element.placeholder}`);
  return action.action === "click" && (["checkbox", "radio", "switch"].includes(element.role) || /^(?:save|update|apply)\b/i.test(element.name));
}

/**
 * Why this action has to wait for the person, or null. `address` is the other site it would reach, when there is one, so the panel
 * can ask for access to it in the same approval.
 */
export function approvalTrigger(action, snapshot) {
  const element = action.targetIndex ? snapshot.elements[action.targetIndex - 1] : null;
  const here = hostOf(snapshot.url);
  const elsewhere = (value) => (hostOf(value) && hostOf(value) !== here ? value : null);
  if (action.action === "navigate" && elsewhere(action.value)) {
    return { code: "cross_domain", message: `This goes to a different site: ${hostOf(action.value)}.`, address: action.value };
  }
  if (action.action === "navigate" && acts(action.value)) {
    return { code: "sensitive_action", message: "Opening this address may change something.", address: null };
  }
  if (action.action === "click" && element) {
    const address = elsewhere(element.href);
    const also = address ? ` It goes to a different site: ${hostOf(address)}.` : "";
    if (element.submits) return { code: "form_submit", message: `This submits a form.${also}`, address };
    if (SENSITIVE_VERBS.test(element.name)) return { code: "sensitive_action", message: `The control says “${element.name}”.${also}`, address };
    if (address) return { code: "cross_domain", message: `This goes to a different site: ${hostOf(address)}.`, address };
    if (element.href && acts(element.href)) return { code: "sensitive_action", message: "This link may change something when opened.", address: null };
  }
  if (action.action === "select" && element && (SENSITIVE_VERBS.test(action.value) || SENSITIVE_VERBS.test(element.name))) {
    return { code: "sensitive_action", message: `This chooses “${action.value}” in “${element.name}”.`, address: null };
  }
  if (changesAccount(action, element, snapshot)) return { code: "account_settings", message: "This changes an account or security setting.", address: null };
  if (action.requiresApproval) return { code: "flagged", message: "VibhavGPT asked you to check this step.", address: null };
  return null;
}

/**
 * What the chosen approval mode makes of an action: why it has to wait, or null. The panel and the API both apply this.
 * Full Access asks for nothing itself; another site still needs the browser's own permission, which only the person can give.
 */
export function approvalFor(mode, action, snapshot) {
  const trigger = approvalTrigger(action, snapshot);
  if (mode === "full") {
    return trigger?.address ? { code: "site_access", message: `The browser needs your OK before VibhavGPT can use ${hostOf(trigger.address)}.`, address: trigger.address } : null;
  }
  if (mode === "ask" && ACTING.has(action.action) && (!trigger || trigger.code === "flagged")) {
    return { code: "ask_every", message: "You asked to approve every action.", address: null };
  }
  return trigger;
}

/** Strict check of a task plan, on both sides: numbered by the panel, so any numbering in a line is removed. */
export function parsePlan(raw) {
  const limits = AGENT_LIMITS;
  onlyKeys(raw, ["steps", "sensitive", "search", "start"], "plan");
  const list = (value, most, what) => {
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) invalid(`${what} must be a list of text.`);
    return value.map((item) => item.replace(/\s+/g, " ").replace(/^\s*(?:\d+[.)]|[-•*])\s*/, "").trim().slice(0, limits.planLineChars)).filter(Boolean).slice(0, most);
  };
  const steps = list(raw.steps, limits.planSteps, "steps");
  if (!steps.length) invalid("A plan needs steps.");
  if (!absent(raw.search) && typeof raw.search !== "string") invalid("search must be text.");
  // Only a task that starts on a blank tab has somewhere to open first.
  const start = startAddress(raw.start);
  return {
    steps,
    sensitive: absent(raw.sensitive) ? [] : list(raw.sensitive, limits.planSensitive, "sensitive"),
    search: absent(raw.search) ? null : raw.search.replace(/\s+/g, " ").trim().slice(0, limits.queryChars) || null,
    ...(start ? { start } : {}),
  };
}

/** One plain sentence for the log and the confirmation card. */
export function describeAction(action, snapshot) {
  const element = action.targetIndex ? snapshot.elements[action.targetIndex - 1] : null;
  const target = element ? `${element.name ? `“${element.name}”` : element.role || element.tag}` : "";
  switch (action.action) {
    case "click": return `Click ${target}`;
    case "hover": return `Point at ${target}`;
    case "type": return action.value ? `Type “${action.value}” into ${target}` : `Clear ${target}`;
    case "select": return `Choose “${action.value}” in ${target}`;
    case "scroll": return `Scroll ${action.value}`;
    case "navigate": return `Open ${action.value}`;
    case "wait": return `Wait ${action.amount / 1000} seconds`;
    case "extract": return "Note down the page text";
    default: return "Finish";
  }
}

// Instructions the person types while a run is going are part of their goal: the one field the planner is told comes from them. The
// oldest ones give way when the goal would be too long; the task itself and the newest instruction are always kept.
const ADDED = "\n\nWhile you were working I added these instructions. The newest one wins over anything above:";

export function goalWithInstructions(goal, instructions) {
  const kept = [...instructions];
  for (;;) {
    const text = kept.length ? goal + ADDED + kept.map((line) => `\n- ${line}`).join("") : goal;
    if (text.length <= AGENT_LIMITS.goalChars || kept.length <= 1) return text;
    kept.shift();
  }
}
