// The VibhavGPT side panel: one conversation where messages, things brought from a page and Auto-Browse runs sit together. Everything
// shown from a page, a reply or the planner is written as text, never as HTML.
import { SITE_ORIGIN } from "./agent-config.js";
import { AGENT_LIMITS, APPROVAL_MODES, safeUrl } from "./agent-policy.js";
import { autoBrowseSupported, createRun, setPaused, startRun, steer, stopRun } from "./auto-browse.js";
import { getAccount, getConversation, hasAccess, listConversations, requestAccess, streamReply, uploadImage } from "./chat-api.js";
import { renderMarkdown } from "./markdown.js";
import { MODELS, PLAN_NEEDED, modelName, planIncludes } from "./models.js";
import { SELECTION_LIMIT, captureTab, readFromPage, readImageFile } from "./page-tools.js";

const $ = (selector) => document.querySelector(selector);
const scroller = $("#scroller");
const feed = $("#thread");
const promptBox = $("#prompt");
const sendButton = $("#send");
const autoButton = $("#auto");
const addButton = $("#add");
const addMenu = $("#add-menu");
const modeButton = $("#mode");
const modeMenu = $("#mode-menu");
const modelButton = $("#model");
const modelMenu = $("#model-menu");
const planLayer = $("#plan-layer");
const fullWarning = $("#full-warning");
const chipList = $("#chips");

// Plans with VibhavGPT Vulcan: Auto-Browse, pictures, and the strictest handling for anything brought from a page.
const PAID = new Set(["pro", "max", "paid"]);
const PLAN_NAMES = { free: "Free", plus: "Plus", pro: "Pro", max: "Max", paid: "Max" };
const MODE_NAMES = { smart: "Smart", ask: "Ask all", full: "Full Access" };
const NEEDS_PAID = "Pictures need VibhavGPT Vulcan, which is part of Pro and Max.";
const STATUS = { searching: "Searching the web…", queued: "Waiting for a free slot…", attachments: "Reading your attachment…", responding: "Writing…" };

const store = {
  get(key) { try { return localStorage.getItem(`vibhavgpt.${key}`); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(`vibhavgpt.${key}`, value); } catch { /* the choice lasts until the panel closes */ } },
};

// `strict`: something in this conversation went to VibhavGPT Vulcan, so the rest of it stays there.
// `choice`: the model the person picked; `modelKey`: the one that last answered.
const emptyThread = () => ({ conversationId: null, modelKey: null, choice: store.get("model"), strict: false, transient: [] });
let thread = emptyThread();
let chips = [];
let run = null;
let runFace = null;
let reply = null;
let account = null;
// Settings' account card: off, checking, waiting (for a sign-in on the website) or on.
let connection = "off";
let auto = false;

const running = () => Boolean(run && !run.ended);

// ---------- Auto-Browse settings ----------

// Kept in the extension's own storage. A run reads this object at each decision, so a change applies from its next action.
const settings = { mode: "smart", skipPlan: false };
const extension = globalThis.browser ?? globalThis.chrome;
const stored = extension?.storage?.local;

function showMode() {
  for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === settings.mode;
  for (const item of modeMenu.querySelectorAll("button")) item.setAttribute("aria-checked", String(item.dataset.mode === settings.mode));
  $("#skip-plan").checked = settings.skipPlan;
  $("#skip-plan").disabled = settings.mode !== "full";
  $("#mode-label").textContent = MODE_NAMES[settings.mode];
  modeButton.setAttribute("aria-label", `Approval mode: ${MODE_NAMES[settings.mode]}`);
  modeButton.classList.toggle("danger", settings.mode === "full");
  composerState();
}

async function loadSettings() {
  const found = (await stored?.get(["approvalMode", "skipPlanInFull"])) ?? {};
  // Someone who asked to approve every action before there were modes keeps that.
  settings.mode = APPROVAL_MODES.includes(found.approvalMode) ? found.approvalMode : store.get("askEvery") === "1" ? "ask" : "smart";
  settings.skipPlan = found.skipPlanInFull === true;
  showMode();
}

function saveMode(mode) {
  settings.mode = mode;
  void stored?.set({ approvalMode: mode });
  showMode();
}

// Full Access is only ever switched on from its warning.
let warningFrom = null;
function chooseMode(mode, opener) {
  if (mode !== "full" || settings.mode === "full") return saveMode(mode);
  showMode();
  warningFrom = opener;
  fullWarning.hidden = false;
  for (const node of [...behind(), $("#settings"), $("#scrim")]) node.inert = true;
  $("#full-cancel").focus();
}

function closeWarning() {
  fullWarning.hidden = true;
  for (const node of [$("#settings"), $("#scrim")]) node.inert = false;
  for (const node of behind()) node.inert = Boolean(opened);
  warningFrom?.focus();
}

function toggleModes(open = modeMenu.hidden) {
  if (open) {
    toggleMenu(false);
    toggleModels(false);
  }
  modeMenu.hidden = !open;
  modeButton.setAttribute("aria-expanded", String(open));
  if (open) modeMenu.querySelector('[aria-checked="true"]').focus();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text, onClick) {
  const node = element("button", className, text);
  node.type = "button";
  node.onclick = onClick;
  return node;
}

const notice = (message) => { $("#notice").textContent = message; };

function scrollToEnd(force = true) {
  if (force || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80) scroller.scrollTop = scroller.scrollHeight;
}

function append(node) {
  $("#empty").hidden = true;
  feed.append(node);
  scrollToEnd();
  return node;
}

// ---------- models ----------

// Whatever was brought from a page is answered by Vulcan on the plans that have it, and the conversation then stays there.
const heldToVulcan = () => thread.strict || (chips.length > 0 && PAID.has(account?.tier));
const chosenModel = (tier, of = thread) => {
  const found = MODELS.find((model) => model.id === of.choice);
  return found && planIncludes(tier, found) ? found.id : null;
};
const shownModel = () => (heldToVulcan() ? "vesper" : chosenModel(account?.tier ?? null) ?? thread.modelKey ?? "lumen");

function showModel() {
  modelButton.hidden = auto || running();
  const name = modelName(shownModel());
  $("#model-label").textContent = name;
  modelButton.setAttribute("aria-label", `Model: ${name}`);
}

function renderModels() {
  const held = heldToVulcan();
  const tier = account?.tier ?? null;
  const note = $("#model-note");
  note.hidden = !held;
  note.textContent = held ? "This conversation includes something from a page, so VibhavGPT Vulcan answers it." : "";
  modelMenu.replaceChildren(note, ...MODELS.map((model) => {
    const item = button("", undefined, () => {
      thread.choice = model.id;
      store.set("model", model.id);
      toggleModels(false);
      modelButton.focus();
      showModel();
    });
    item.dataset.model = model.id;
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", String(model.id === shownModel()));
    item.disabled = !planIncludes(tier, model) || (held && model.id !== "vesper");
    const name = element("strong", "", model.name);
    if (!planIncludes(tier, model)) name.append(element("em", "", PLAN_NEEDED[model.plan]));
    item.append(name, element("span", "", model.description));
    return item;
  }));
}

function toggleModels(open = modelMenu.hidden) {
  if (open) {
    toggleMenu(false);
    toggleModes(false);
    renderModels();
  }
  modelMenu.hidden = !open;
  modelButton.setAttribute("aria-expanded", String(open));
  if (open) (modelMenu.querySelector('[aria-checked="true"]:not(:disabled)') ?? modelMenu.querySelector("button:not(:disabled)"))?.focus();
}

// The conversation's name, on the button that opens the others.
function setTitle(text) {
  const title = text?.replace(/\s+/g, " ").trim().slice(0, 80) || "New chat";
  $("#thread-title").textContent = title;
  $("#open-history").setAttribute("aria-label", `History. Current conversation: ${title}`);
}

// ---------- the composer ----------

function composerState() {
  const stopping = Boolean(reply) && !running();
  sendButton.dataset.mode = stopping ? "stop" : "send";
  sendButton.setAttribute("aria-label", stopping ? "Stop reply" : running() ? "Add instruction" : "Send");
  sendButton.disabled = false;
  autoButton.disabled = running() || Boolean(reply);
  autoButton.setAttribute("aria-pressed", String(auto));
  addButton.disabled = running();
  // Shown wherever a task can be sent, and always while Full Access is on.
  modeButton.hidden = !autoBrowseSupported || !(auto || running() || settings.mode === "full");
  promptBox.placeholder = running() ? "Add an instruction while VibhavGPT works…" : auto ? "Describe a task for this page…" : "Message VibhavGPT…";
  $("#disclosure").textContent = auto || running()
    ? "Auto-Browse sends your task and the visible page to VibhavGPT, without password or card fields."
    : "Only what you type and attach is sent.";
  renderChips();
}

function renderChips() {
  // A run takes its instructions from the person alone, so what was brought from pages waits until Auto-Browse is off.
  const shown = auto || running() ? chips.filter((chip) => chip.type !== "context") : chips;
  chipList.replaceChildren(...shown.map((chip) => {
    const item = element("li");
    const body = element("span", "chip-body");
    if (chip.type === "image") {
      const preview = element("img");
      preview.src = chip.url;
      preview.alt = "Image to send";
      item.append(preview);
      body.append(element("span", "chip-title", chip.host ? `Screenshot of ${chip.host}` : "Image"), element("span", "chip-text", "Check it for private details before sending."));
    } else {
      const title = chip.type === "context" ? `Includes the Auto-Browse result from ${chip.host}` : `${chip.type === "title" ? "Title" : "Quote"} from ${chip.host}`;
      body.append(element("span", "chip-title", title));
      const text = element("span", "chip-text", chip.text);
      text.dir = "auto";
      body.append(text);
    }
    const remove = button("icon", "×", () => {
      chips = chips.filter((other) => other !== chip);
      if (chip.url) URL.revokeObjectURL(chip.url);
      renderChips();
      promptBox.focus();
    });
    remove.setAttribute("aria-label", "Remove");
    item.append(body, remove);
    return item;
  }));
  chipList.hidden = !shown.length;
  showModel();
}

function setAuto(on) {
  auto = on && autoBrowseSupported;
  notice("");
  composerState();
}

// ---------- bringing things from a page ----------

const quoted = () => chips.filter((chip) => chip.type !== "image").map((chip) => chip.text).join("\n\n");

function toggleMenu(open = addMenu.hidden) {
  if (open) {
    toggleModes(false);
    toggleModels(false);
  }
  addMenu.hidden = !open;
  addButton.setAttribute("aria-expanded", String(open));
  const paidOnly = Boolean(account) && !PAID.has(account.tier);
  for (const item of [$("#add-shot"), $("#add-file")]) {
    item.disabled = paidOnly;
    item.title = paidOnly ? NEEDS_PAID : "";
  }
  if (open) addMenu.querySelector("button").focus();
}

// Reads are asynchronous: one that finishes after the conversation was cleared is dropped.
async function bring(read, make) {
  toggleMenu(false);
  const mine = thread;
  notice("Reading the page…");
  try {
    const found = await read();
    if (mine !== thread) return;
    make(found);
    renderChips();
    promptBox.focus();
  } catch (error) {
    if (mine === thread) notice(error.message);
  }
}

function addText(type, { host, text }) {
  if (quoted().length + text.length + 2 > SELECTION_LIMIT) return notice("Quotes can total 4,000 characters. Remove one to add another.");
  chips.push({ type, host, text });
  if (auto) setAuto(false);
  notice("Added. Nothing is sent until you press Send.");
}

function addImage({ host = "", blob }) {
  for (const chip of chips) if (chip.url) URL.revokeObjectURL(chip.url);
  chips = chips.filter((chip) => chip.type !== "image");
  chips.push({ type: "image", host, blob, url: URL.createObjectURL(blob) });
  if (auto) setAuto(false);
  notice("Added. Check the picture before you send it.");
}

// ---------- messages ----------

function userMessage(text, { quote = "", image = null, note = "", className = "" } = {}) {
  const node = element("div", `message user ${className}`.trim());
  if (image) {
    const picture = element("img");
    picture.src = image;
    picture.alt = "Image you sent";
    node.append(picture);
  }
  if (quote) node.append(element("blockquote", "", quote));
  if (note) node.append(element("div", "note", note));
  const body = element("div", "", text);
  body.dir = "auto";
  node.append(body);
  return append(node);
}

function assistantMessage(content = "", { error = false } = {}) {
  const node = element("div", `message assistant${error ? " error" : ""}`);
  node.dir = "auto";
  if (content) node.append(renderMarkdown(content));
  return append(node);
}

function replyView() {
  const node = assistantMessage();
  const waiting = element("div", "thinking");
  const label = element("span", "", "Thinking…");
  waiting.append(element("span", "spinner"), label);
  const body = element("div");
  node.append(body, waiting);
  return {
    node,
    status(phase) { label.textContent = STATUS[phase] ?? "Thinking…"; },
    stream(text) {
      body.replaceChildren(renderMarkdown(text));
      waiting.hidden = Boolean(text);
      scrollToEnd(false);
    },
    finish(result) {
      waiting.remove();
      body.replaceChildren(renderMarkdown(result.reply));
      if (result.attachment) body.append(element("p", "note", `VibhavGPT made a file: ${result.attachment.name}. Open the conversation on vibhavgpt.com to download it.`));
      if (result.pendingAction) body.append(element("p", "note", "This needs your approval. Open the conversation on vibhavgpt.com to review it."));
      scrollToEnd(false);
    },
    fail(message, { signedOut = false } = {}) {
      waiting.remove();
      node.classList.add("error");
      node.append(element("p", "", message));
      if (signedOut) node.append(button("secondary sign-in", "Sign in to VibhavGPT", connect));
      scrollToEnd();
    },
    stopped() {
      waiting.remove();
      node.append(element("p", "note", "Stopped."));
    },
  };
}

// ---------- chat ----------

let checking = null;
// One check at a time; everyone who asks meanwhile gets its answer.
function checkAccount() {
  checking ??= getAccount().then((found) => {
    if (connection === "waiting") notice("Connected to VibhavGPT.");
    account = found;
    connection = "on";
    showAccount();
    return found;
  }, (error) => {
    if (error.status === 401) signedOut();
    throw error;
  }).finally(() => { checking = null; });
  return checking;
}

function signedOut() {
  account = null;
  if (connection !== "waiting") connection = "off";
  showAccount();
}

const loadAccount = async () => account ?? checkAccount();

async function sendChat(text) {
  if (!text) return notice(chips.length ? "Add a question to go with it." : "");
  // Asked first, while the click or key press still counts.
  const access = requestAccess();
  const controller = new AbortController();
  const mine = thread;
  const attached = chips;
  const image = attached.find((chip) => chip.type === "image");
  const quote = attached.filter((chip) => chip !== image).map((chip) => chip.text).join("\n\n");
  reply = controller;
  chips = [];
  promptBox.value = "";
  notice("");
  if (!feed.childElementCount) setTitle(text);
  userMessage(text, { quote, image: image?.url ?? null });
  const view = replyView();
  composerState();
  let saved = false;
  let written = "";
  try {
    if (!(await access)) throw new Error("VibhavGPT needs access to its own service to chat. Send again and choose Allow.");
    const { tier } = await loadAccount();
    if (image && !PAID.has(tier)) throw new Error(NEEDS_PAID);
    const attachmentIds = image ? [await uploadImage(image.blob, "page-image.png", controller.signal)] : [];
    const strict = mine.strict || (Boolean(quote || image) && PAID.has(tier));
    const send = (model) => streamReply({
      message: text,
      ...(mine.conversationId ? { conversationId: mine.conversationId } : {}),
      ...(quote ? { quote } : {}),
      ...(attachmentIds.length ? { attachmentIds } : {}),
      ...(mine.transient.length ? { sessionAnswers: mine.transient } : {}),
      ...(model ? { model } : {}),
    }, {
      signal: controller.signal,
      onEvent(event, data) {
        if (event === "conversation" && data.conversationId) {
          mine.conversationId = data.conversationId;
          saved = true;
        } else if (event === "status") {
          view.status(data.phase);
        } else if (event === "delta") {
          // The server filters what it streams, and takes back anything it later finds was the model's reasoning.
          if (data.reset) written = "";
          else if (typeof data.text === "string") written += data.text;
          view.stream(written);
        }
      },
    });
    let model = strict ? "vesper" : chosenModel(tier, mine) ?? mine.modelKey;
    let result;
    try {
      result = await send(model);
    } catch (error) {
      // A conversation that has used Vulcan can't be answered by another tier. The refusal comes before anything is sent on.
      if (error.code !== "vesper_history_locked" || model === "vesper") throw error;
      model = "vesper";
      result = await send(model);
    }
    mine.conversationId = result.conversationId ?? mine.conversationId;
    if (result.modelKey && !["image", "study"].includes(result.modelKey)) mine.modelKey = result.modelKey;
    mine.strict ||= model === "vesper";
    // A web-searched answer isn't stored, so it is sent back for a follow-up to build on, as the website does.
    if (result.transientSearch && result.messageId) mine.transient = [...mine.transient, { messageId: result.messageId, content: result.reply, sources: result.sources }].slice(-3);
    view.finish(result);
  } catch (error) {
    if (controller.signal.aborted) {
      view.stopped();
    } else {
      if (error.status === 401) signedOut();
      view.fail(error.message, { signedOut: error.status === 401 });
      // Nothing was saved, so what was typed and attached goes back into the composer.
      if (!saved && mine === thread) {
        if (!promptBox.value) promptBox.value = text;
        chips = [...attached, ...chips];
      }
    }
  } finally {
    if (reply === controller) reply = null;
    composerState();
  }
}

// ---------- Auto-Browse ----------

function createRunView() {
  const section = element("section", "run");
  const live = element("div", "run-live");
  const spinner = element("span", "spinner");
  const status = element("span", "run-status");
  status.setAttribute("role", "status");
  const steps = element("ol", "steps");
  const current = () => run;
  let planned = false;
  const planList = (lines) => {
    const list = element("ol", "plan-steps");
    list.append(...lines.map((line) => element("li", "", line)));
    return list;
  };
  // The pill shimmers while VibhavGPT is thinking or acting, and rests while it waits for the person.
  const busy = (value) => live.classList.toggle("busy", value);
  const pause = button("run-pause", "Pause", () => setPaused(current(), !current().paused));
  const stop = button("run-stop", "Stop", () => stopRun(current()));
  live.append(spinner, status, pause, stop);
  section.append(live);
  append(section);
  const hosts = [];
  let lastHost = "";
  let card = null;

  return {
    // The plan pops up over the conversation and, once approved, stays in the run as one line.
    plan(plan, { mode, approved }) {
      const record = () => {
        planned = true;
        const box = element("details", "plan-record");
        box.append(element("summary", "", `Plan · ${plan.steps.length} ${plan.steps.length === 1 ? "step" : "steps"}`), planList(plan.steps));
        section.insertBefore(box, live);
        scrollToEnd();
      };
      if (approved) {
        record();
        return null;
      }
      const sheet = element("section", "plan-card");
      sheet.id = "agent-plan";
      sheet.setAttribute("role", "dialog");
      sheet.setAttribute("aria-labelledby", "plan-title");
      const body = element("div", "plan-body");
      body.tabIndex = 0;
      const title = element("h2", "", "Plan for this task");
      title.id = "plan-title";
      body.append(title);
      if (plan.start) {
        const line = element("p", "plan-start", `Opens ${safeUrl(plan.start, 200)} in this tab.`);
        body.append(line);
      }
      body.append(planList(plan.steps));
      if (plan.sensitive.length) {
        const list = element("ul", "plan-sensitive");
        list.append(...plan.sensitive.map((line) => element("li", "", line)));
        const heading = { smart: "VibhavGPT will ask again before:", ask: "VibhavGPT asks before every action, including:", full: "Full Access is on, so these run without asking:" }[mode];
        body.append(element("p", "plan-asks", heading), list);
      } else {
        body.append(element("p", "note", {
          smart: "It will still ask before anything sensitive.",
          ask: "It will ask before every action.",
          full: "Full Access is on: it won’t ask again during this task.",
        }[mode]));
      }
      if (plan.search) body.append(element("p", "note plan-search", `Searched the web for “${plan.search}”.`));
      body.append(element("p", "note", plan.start ? "Nothing happens until you approve." : "Nothing on the page is touched until you approve."));
      const approve = button("primary", "Approve Task");
      const cancel = button("secondary", "Cancel");
      approve.id = "plan-approve";
      cancel.id = "plan-cancel";
      const row = element("div", "row");
      row.append(approve, cancel);
      sheet.append(body, row);
      planLayer.replaceChildren(sheet);
      planLayer.hidden = false;
      cancel.focus({ preventScroll: true });
      return {
        approve,
        cancel,
        remove(answer) {
          if (sheet.parentNode !== planLayer) return;
          const held = sheet.contains(document.activeElement);
          planLayer.replaceChildren();
          planLayer.hidden = true;
          if (answer === "approved") record();
          if (held) promptBox.focus();
        },
      };
    },
    status(text) {
      status.textContent = text;
      busy(!/^(?:Waiting for you|Paused|Pausing)/.test(text));
      scrollToEnd(false);
    },
    site(host) {
      lastHost = host;
      if (!hosts.includes(host)) hosts.push(host);
    },
    paused(flag) {
      pause.textContent = flag ? "Resume" : "Pause";
      spinner.classList.toggle("paused", flag);
      if (flag) busy(false);
      if (flag) status.textContent = card ? "Paused. Answer the card, then press Resume." : "Pausing after this step…";
    },
    step({ text, reason }) {
      const item = element("li");
      const what = element("bdi", "", text);
      item.append(what);
      if (reason) item.append(element("span", "why", reason));
      const result = element("span", "result");
      item.append(result);
      steps.append(item);
      return (outcome) => { result.textContent = outcome; };
    },
    card({ title, what, why, reason, approveLabel = "Approve", cancelLabel = "Cancel" }) {
      card = element("section", "card approval");
      card.id = "agent-confirm";
      card.setAttribute("role", "alertdialog");
      card.setAttribute("aria-labelledby", "agent-confirm-title");
      card.setAttribute("aria-describedby", "agent-confirm-what agent-confirm-why");
      const line = (tag, id, className, text) => Object.assign(element(tag, className, text), { id });
      const approve = button("primary", approveLabel);
      const cancel = button("secondary", cancelLabel);
      approve.id = "agent-approve";
      cancel.id = "agent-cancel";
      const row = element("div", "row");
      row.append(approve, cancel);
      card.append(line("h2", "agent-confirm-title", "", title), line("p", "agent-confirm-what", "what", what), line("p", "agent-confirm-why", "why", why));
      if (reason) card.append(line("p", "agent-confirm-reason", "reason", reason));
      card.append(row);
      const shown = append(card);
      cancel.focus({ preventScroll: true });
      return {
        approve,
        cancel,
        remove() {
          shown.remove();
          if (card === shown) card = null;
        },
      };
    },
    // Keeps the live pill, and any open card, under the newest message.
    lower() {
      feed.append(section);
      if (card) feed.append(card);
      scrollToEnd();
    },
    end({ kind, message }) {
      live.remove();
      const count = steps.children.length;
      const where = hosts.length > 1 ? `${hosts[0]} +${hosts.length - 1}` : hosts[0];
      const counted = `${count} ${count === 1 ? "step" : "steps"}`;
      if (count) {
        const details = element("details", "step-log");
        details.append(element("summary", "", kind === "done" ? `Browsed ${where} · ${counted}` : `Stopped on ${lastHost} · ${counted}`), steps);
        section.append(details);
      } else if (kind === "done" && where) {
        section.append(element("div", "note", `Read ${where}`));
      } else if (!planned) {
        section.remove();
      }
      if (kind === "done") {
        assistantMessage(message);
        if (lastHost) {
          chips = chips.filter((chip) => chip.type !== "context");
          chips.push({ type: "context", host: lastHost, text: `Auto-Browse on ${lastHost} reported: ${message}`.slice(0, 1500) });
        }
      } else {
        const node = assistantMessage("", { error: kind === "error" });
        node.append(element("p", "", message));
      }
      scrollToEnd();
      // The run is marked ended before this is called.
      composerState();
    },
  };
}

function browse(text) {
  if (!text) return notice("Describe what VibhavGPT should do first.");
  if (chips.some((chip) => chip.type !== "context")) return notice("Auto-Browse follows only what you type. Remove the attachment, or turn Auto-Browse off to ask about it.");
  if (text.length > AGENT_LIMITS.goalChars) return notice("Keep an Auto-Browse task under 1,000 characters.");
  chips = [];
  promptBox.value = "";
  notice("");
  if (!feed.childElementCount) setTitle(text);
  userMessage(text);
  runFace = createRunView();
  run = createRun({ goal: text, settings, ready: settingsReady, view: runFace });
  composerState();
  return startRun(run);
}

function instruct(text) {
  if (!text) return;
  const problem = steer(run, text);
  if (problem) return notice(problem);
  promptBox.value = "";
  notice("");
  userMessage(text, { className: "steer" });
  runFace.lower();
}

function submit() {
  const text = promptBox.value.trim();
  if (running()) return instruct(text);
  if (reply) return undefined;
  return auto ? browse(text) : sendChat(text);
}

// ---------- conversations ----------

function clearThread() {
  if (running()) stopRun(run);
  reply?.abort();
  reply = null;
  run = runFace = null;
  for (const chip of chips) if (chip.url) URL.revokeObjectURL(chip.url);
  chips = [];
  thread = emptyThread();
  feed.replaceChildren();
  $("#empty").hidden = false;
  setTitle("");
  promptBox.value = "";
  notice("");
}

function newChat() {
  clearThread();
  setAuto(store.get("autoDefault") === "1");
  promptBox.focus();
}

function savedMessage(message) {
  if (message.role === "user") {
    let text = String(message.content ?? "");
    let quote = "";
    if (message.quoted) {
      const lines = text.split("\n");
      const end = lines.findIndex((line) => !line.startsWith(">"));
      quote = lines.slice(0, end < 0 ? lines.length : end).map((line) => line.replace(/^> ?/, "")).join("\n");
      text = end < 0 ? "" : lines.slice(end).join("\n").trim();
    }
    userMessage(text, { quote, note: message.attachment ? `Attached: ${message.attachment.name}` : "" });
    return;
  }
  const node = assistantMessage(message.content);
  if (!message.content && message.transientSearch) node.append(element("p", "note", "This answer came from a live web search and wasn’t saved."));
  if (message.attachment) node.append(element("p", "note", `File: ${message.attachment.name}. Open it on vibhavgpt.com.`));
  if (message.pendingAction) node.append(element("p", "note", "This has an action to review on vibhavgpt.com."));
  if (message.interrupted) node.append(element("p", "note", "This reply was cut off."));
}

async function openConversation({ id, title }) {
  const status = $("#history-status");
  status.textContent = "Opening…";
  try {
    const record = await getConversation(id);
    closeDrawer();
    clearThread();
    setAuto(false);
    thread.conversationId = id;
    // A saved conversation carries on with its own model until the person picks another.
    thread.choice = null;
    setTitle(record.conversation?.title ?? title);
    thread.modelKey = record.conversation?.model ?? null;
    thread.strict = thread.modelKey === "vesper" || record.history.some((message) => message.model === "vesper");
    if (record.hasMore) append(element("p", "note", "Earlier messages are on vibhavgpt.com."));
    record.history.forEach(savedMessage);
    composerState();
    scrollToEnd();
    promptBox.focus();
  } catch (error) {
    status.textContent = error.message;
  }
}

const when = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};

async function showHistory() {
  const access = requestAccess();
  openDrawer($("#history"), $("#open-history"));
  const status = $("#history-status");
  const list = $("#history-list");
  status.textContent = "Loading…";
  list.replaceChildren();
  try {
    if (!(await access)) throw new Error("Allow access to VibhavGPT to see your conversations.");
    // Study sessions and builds need their own workspaces on the website.
    const found = (await listConversations()).filter((conversation) => !conversation.mode || conversation.mode === "chat");
    list.replaceChildren(...found.map((conversation) => {
      const item = element("li");
      const open = button("", undefined, () => openConversation(conversation));
      if (conversation.id === thread.conversationId) open.setAttribute("aria-current", "true");
      const title = element("span", "title", conversation.title || "Untitled");
      title.dir = "auto";
      open.append(title, element("span", "when", when(conversation.updatedAt)));
      item.append(open);
      return item;
    }));
    status.textContent = found.length ? "" : "No conversations yet.";
  } catch (error) {
    status.textContent = error.message;
  }
}

// ---------- settings and drawers ----------

const CONNECTION = { off: "Not connected", checking: "Checking…", waiting: "Waiting for you to sign in…", on: "Connected" };

function showAccount(problem = "") {
  $("#account-card").dataset.state = connection;
  $("#account-state").textContent = CONNECTION[connection];
  $("#account-name").textContent = account ? account.name || "Signed in" : "";
  $("#account-email").textContent = account?.email ?? "";
  const badge = $("#plan-badge");
  badge.hidden = !account;
  badge.textContent = account ? PLAN_NAMES[account.tier] ?? "Free" : "";
  const action = $("#connect");
  action.hidden = connection === "on";
  action.disabled = connection === "checking";
  action.textContent = connection === "waiting" ? "Open the sign-in page again" : "Connect to VibhavGPT";
  $("#account-note").textContent = problem
    || (connection === "waiting" ? "Sign in on the vibhavgpt.com tab. This panel updates by itself." : "")
    || (account && !PAID.has(account.tier) ? "Auto-Browse and pictures are part of Pro and Max." : "");
  composerState();
}

// Connect: access to VibhavGPT, then the live session, then the website's sign-in page when there is none.
async function connect() {
  // Asked first, while the click still counts.
  const access = requestAccess();
  connection = "checking";
  showAccount();
  try {
    if (!(await access)) {
      connection = "off";
      return showAccount("Allow access to VibhavGPT, then press Connect again.");
    }
    await checkAccount();
  } catch (error) {
    if (error.status !== 401) {
      connection = account ? "on" : "off";
      return showAccount(error.message);
    }
    connection = "waiting";
    showAccount();
    await extension.tabs.create({ url: `${SITE_ORIGIN}/login` });
  }
  return undefined;
}

// Looks again whenever the person may just have signed in.
let lookAgain = false;
async function recheck() {
  if (connection !== "waiting") return;
  if (checking) {
    lookAgain = true;
    return;
  }
  do {
    lookAgain = false;
    await checkAccount().catch(() => {});
  } while (lookAgain && connection === "waiting");
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  store.set("theme", theme);
  $("#theme-light").setAttribute("aria-pressed", String(theme === "light"));
  $("#theme-dark").setAttribute("aria-pressed", String(theme === "dark"));
}

let opened = null;
const behind = () => [$(".top"), $(".stage"), $(".dock")];

function openDrawer(drawer, opener) {
  closeDrawer();
  opened = { drawer, opener };
  drawer.hidden = false;
  $("#scrim").hidden = false;
  for (const node of behind()) node.inert = true;
  drawer.querySelector(".close").focus();
}

function closeDrawer() {
  if (!opened) return;
  const { drawer, opener } = opened;
  opened = null;
  drawer.hidden = true;
  $("#scrim").hidden = true;
  for (const node of behind()) node.inert = false;
  opener.focus();
}

// ---------- wiring ----------

sendButton.onclick = () => (reply && !running() ? reply.abort() : submit());
promptBox.onkeydown = (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  submit();
};
promptBox.oninput = () => notice("");
autoButton.onclick = () => setAuto(!auto);
autoButton.hidden = !autoBrowseSupported;
addButton.onclick = () => toggleMenu();
$("#add-quote").onclick = () => bring(() => readFromPage(), (found) => addText("quote", found));
$("#add-title").onclick = () => bring(() => readFromPage({ title: true }), (found) => addText("title", found));
$("#add-shot").onclick = () => bring(captureTab, addImage);
$("#add-file").onclick = () => {
  toggleMenu(false);
  $("#file").click();
};
$("#file").onchange = () => {
  const [file] = $("#file").files;
  $("#file").value = "";
  if (file) void bring(() => readImageFile(file), addImage);
};
document.querySelector('[data-suggest="quote"]').onclick = () => bring(() => readFromPage(), (found) => addText("quote", found));
document.querySelector('[data-suggest="browse"]').onclick = () => {
  setAuto(true);
  promptBox.focus();
};
document.querySelector('[data-suggest="site"]').onclick = () => {
  setAuto(true);
  if (!promptBox.value) promptBox.value = "Go to ";
  promptBox.focus();
  promptBox.setSelectionRange(promptBox.value.length, promptBox.value.length);
};
for (const item of document.querySelectorAll('[data-suggest="browse"], [data-suggest="site"]')) item.hidden = !autoBrowseSupported;
$("#new-chat").onclick = newChat;
$("#open-history").onclick = showHistory;
$("#open-settings").onclick = async () => {
  openDrawer($("#settings"), $("#open-settings"));
  showAccount();
  // Looked up afresh each time: the person may have signed in or out on the website since.
  if (await hasAccess()) await checkAccount().catch((error) => error.status === 401 || showAccount(error.message));
};
$("#connect").onclick = connect;
window.addEventListener("focus", recheck);
document.addEventListener("visibilitychange", () => { if (!document.hidden) void recheck(); });
extension?.tabs?.onActivated?.addListener(() => void recheck());
extension?.tabs?.onUpdated?.addListener((_id, change) => { if (change.status === "complete") void recheck(); });
for (const close of document.querySelectorAll(".drawer .close")) close.onclick = closeDrawer;
$("#scrim").onclick = closeDrawer;
$("#theme-light").onclick = () => setTheme("light");
$("#theme-dark").onclick = () => setTheme("dark");
$("#auto-default").checked = store.get("autoDefault") === "1";
$("#auto-default").onchange = (event) => store.set("autoDefault", event.target.checked ? "1" : "0");
for (const radio of document.querySelectorAll('input[name="mode"]')) radio.onchange = () => chooseMode(radio.value, radio);
$("#skip-plan").onchange = (event) => {
  settings.skipPlan = event.target.checked;
  void stored?.set({ skipPlanInFull: settings.skipPlan });
};
$("#full-confirm").onclick = () => {
  saveMode("full");
  closeWarning();
};
$("#full-cancel").onclick = closeWarning;
modeButton.onclick = () => toggleModes();
modelButton.onclick = () => toggleModels();
for (const item of modeMenu.querySelectorAll("button")) {
  item.onclick = () => {
    toggleModes(false);
    modeButton.focus();
    chooseMode(item.dataset.mode, modeButton);
  };
}
// Another window's panel may have changed them.
extension?.storage?.onChanged?.addListener((changes, area) => {
  if (area === "local" && (changes.approvalMode || changes.skipPlanInFull)) void loadSettings();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing) return;
  if (!fullWarning.hidden) {
    closeWarning();
  } else if (!addMenu.hidden) {
    toggleMenu(false);
    addButton.focus();
  } else if (!modeMenu.hidden) {
    toggleModes(false);
    modeButton.focus();
  } else if (!modelMenu.hidden) {
    toggleModels(false);
    modelButton.focus();
  } else if (opened) {
    closeDrawer();
  } else if (event.target !== promptBox) {
    // Escape while typing an instruction is not an answer to the plan.
    $("#plan-cancel")?.click();
  }
});
document.addEventListener("click", (event) => {
  if (!addMenu.hidden && !addMenu.contains(event.target) && !addButton.contains(event.target)) toggleMenu(false);
  if (!modeMenu.hidden && !modeMenu.contains(event.target) && !modeButton.contains(event.target)) toggleModes(false);
  if (!modelMenu.hidden && !modelMenu.contains(event.target) && !modelButton.contains(event.target)) toggleModels(false);
});
window.addEventListener("pagehide", () => {
  if (running()) stopRun(run);
  reply?.abort();
});

setTheme(store.get("theme") === "dark" ? "dark" : "light");
setTitle("");
const settingsReady = loadSettings().catch((error) => console.error(error));
setAuto(store.get("autoDefault") === "1");
void hasAccess().then((granted) => granted && loadAccount()).catch(() => {});
