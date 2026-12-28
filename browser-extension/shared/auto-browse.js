// VibhavGPT Auto-Browse. First a plan of the task, which the person approves before anything on the page is touched. Then each step:
// read the page, ask VibhavGPT for one action, check it, wait for the person's approval when their approval mode calls for it, then
// do it. Nothing runs unless the person sends a task with Auto-Browse on, and Stop ends it at once.
// This file does the work; app.js draws it through the `view` it is given.
import { API_ORIGIN } from "./agent-config.js";
import {
  AGENT_LIMITS, SENSITIVE_AUTOCOMPLETE, SENSITIVE_FIELD, approvalFor, describeAction, goalWithInstructions, hostOf, isNewTab,
  isRestrictedAddress, newTabSnapshot, pageForApproval, parseAction, parsePlan, safeUrl, sanitizeSnapshot, siteAccess,
} from "./agent-policy.js";

const api = globalThis.browser ?? globalThis.chrome;

// Offered only where the build can ask for access to a site when a run needs it.
export const autoBrowseSupported = Boolean(api?.runtime?.getManifest?.().optional_host_permissions && api.permissions && api.scripting && api.tabs?.update);

const RING_MS = 450;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Ended extends Error {}

// For a tab the browser won't say anything about: a web page without access, or a blank one.
const ALLOW_TAB = "Allow access to this tab: click the VibhavGPT toolbar icon while the page is showing, then send the task again. If the tab is blank, name a website to open (like docs.google.com).";
const SYSTEM_PAGE = "This is a Chrome system page. Tell me a website to open (like docs.google.com) or switch to a web page.";
// What Chrome says when no extension may script a page. A web page it merely lacks access to is worded differently.
const BROWSER_PAGE = /chrome:\/\/|edge:\/\/|brave:\/\/|chrome-extension:\/\/|devtools:\/\/|file:\/\/|view-source:|extensions gallery|cannot be scripted/i;

const reasonFor = (error) => String(error?.message || error).slice(0, 200);

/**
 * view.status(text)           what the run is doing now
 * view.site(host)             the site it is on
 * view.plan(plan, options)    the task's plan; unless options.approved, a card: { approve, cancel, remove }
 * view.step(entry)            an action about to be taken; returns (result) => void
 * view.card(details)          an approval card: { approve, cancel, remove }
 * view.paused(flag)           the run paused or resumed
 * view.end({ kind, message }) kind is done, stopped, cancelled, limit or error
 *
 * `settings` is read at each decision, so a change of approval mode applies from the next action.
 */
export function createRun({ goal, settings = { mode: "smart", skipPlan: false }, ready = Promise.resolve(), view }) {
  return {
    goal, settings, ready, view, plan: [], instructions: [], revision: 0, history: [], hosts: new Set(), granted: new Set(), abort: new AbortController(),
    paused: false, stopped: false, ended: false, tabId: null, resume: null, dismiss: null, supersede: null,
    // blank: set while the run is still on a page it can't read ("system", or "hidden" when the browser won't say which).
    blank: null, start: null,
  };
}

// The card holds the run until the person answers it. Access to another site is asked for inside the Approve click itself, which
// is the only moment the browser allows it. Answers "approved", "declined" or, when a new instruction replaces it, "replaced".
function waitForAnswer(current, card, { permission = null, replaceable = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (value) => {
      // A late reply from the browser's permission prompt must not touch a card that belongs to a newer run.
      if (answered) return;
      answered = true;
      card.remove(value);
      current.dismiss = current.supersede = null;
      resolve(value);
    };
    current.dismiss = () => answer("declined");
    if (replaceable) current.supersede = () => answer("replaced");
    card.cancel.onclick = () => answer("declined");
    card.approve.onclick = async () => {
      card.approve.onclick = null;
      if (permission) {
        try {
          if (!(await grant(current, permission))) return finish(current, "error", "Access to that site wasn’t allowed, so the run stopped.");
        } catch (error) {
          console.error(error);
          return finish(current, "error", `Couldn’t ask for access to that site: ${reasonFor(error)}`);
        }
      }
      answer(current.stopped ? "declined" : "approved");
    };
  });
}

function confirmStep(current, { permission, replaceable, reason = "", ...details }) {
  if (current.stopped) return Promise.resolve("declined");
  const card = current.view.card({ ...details, reason: reason ? `VibhavGPT’s reason: ${reason}` : "" });
  current.view.status("Waiting for your approval");
  return waitForAnswer(current, card, { permission, replaceable });
}

// Access granted for a run is remembered so it can be given back when the run ends.
async function grant(current, origins) {
  const already = api.permissions.contains({ origins });
  const request = api.permissions.request({ origins });
  const [had, allowed] = await Promise.all([already, request]);
  if (allowed && !had) {
    if (current.ended) await api.permissions.remove({ origins });
    else for (const origin of origins) current.granted.add(origin);
  }
  return allowed;
}

function finish(current, kind, message) {
  if (current.ended) return;
  current.ended = true;
  current.stopped = true;
  current.abort.abort();
  current.dismiss?.();
  current.resume?.();
  // Menus the run was holding open are let go.
  if (current.tabId !== null) void api.scripting.executeScript({ target: { tabId: current.tabId }, func: () => globalThis.vibhavgptAgent?.reset() })?.catch?.(() => {});
  if (current.granted.size) void api.permissions.remove({ origins: [...current.granted] })?.catch?.(() => {});
  current.view.end({ kind, message });
}

export function stopRun(current, message = "Stopped.") {
  finish(current, "stopped", message);
}

export function setPaused(current, paused) {
  if (current.ended || current.paused === paused) return;
  current.paused = paused;
  current.view.paused(paused);
  if (!paused) current.resume?.();
}

/** Adds an instruction to a run in progress. Returns why it couldn't be added, or "". */
export function steer(current, text) {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line || current.ended) return "";
  if (goalWithInstructions(current.goal, [line]).length > AGENT_LIMITS.goalChars) return "That instruction is too long to add to this task. Shorten it, or stop and start again.";
  current.instructions.push(line);
  // A step planned before this arrived is thrown away, including one that is waiting for approval.
  current.revision += 1;
  current.supersede?.();
  return "";
}

// Every await is followed by this: a stopped run does nothing further, and a paused one waits here.
async function checkpoint(current) {
  while (current.paused && !current.stopped) {
    current.view.status("Paused");
    await new Promise((resolve) => { current.resume = resolve; });
    current.resume = null;
  }
  if (current.stopped) throw new Ended();
}

// The person can only watch what is on screen, so a run never acts on a tab they have switched away from.
async function onItsTab(current) {
  for (;;) {
    await checkpoint(current);
    const [active] = await api.tabs.query({ active: true, currentWindow: true });
    if (active?.id === current.tabId) return active;
    setPaused(current, true);
    current.view.status("Paused because you switched tabs. Return to the run’s tab, then press Resume.");
    await new Promise((resolve) => { current.resume = resolve; });
    current.resume = null;
  }
}

async function readPage(current) {
  await api.scripting.executeScript({ target: { tabId: current.tabId }, files: ["agent-page.js"] });
  const [frame] = await api.scripting.executeScript({
    target: { tabId: current.tabId },
    func: (options) => globalThis.vibhavgptAgent.snapshot(options),
    args: [{ limits: AGENT_LIMITS, fieldPattern: SENSITIVE_FIELD.source, autocompletePattern: SENSITIVE_AUTOCOMPLETE.source, snapshotId: crypto.randomUUID() }],
  });
  if (!frame?.result) throw new Error("No page picture.");
  return sanitizeSnapshot(frame.result);
}

// Where the run starts: null on a web page; otherwise why there is nothing to read. The browser hides a tab's address without access,
// so then the answer comes from what it says when asked to run something there.
async function blankness(tab) {
  if (tab.url) return isRestrictedAddress(tab.url) ? "system" : null;
  try {
    await api.scripting.executeScript({ target: { tabId: tab.id }, func: () => true });
    return null;
  } catch (error) {
    return BROWSER_PAGE.test(reasonFor(error)) ? "system" : "hidden";
  }
}

async function observe(current) {
  const tab = await onItsTab(current);
  // Nothing to read yet: the planner is told the tab is blank.
  if (current.blank) return newTabSnapshot(crypto.randomUUID());
  // Browser pages, extension pages, files and blank tabs are never read.
  if (tab.url && !hostOf(tab.url)) throw new Ended("VibhavGPT can’t browse this kind of page. The run has ended.");
  let snapshot;
  try {
    snapshot = await readPage(current);
  } catch (error) {
    const why = reasonFor(error);
    if (BROWSER_PAGE.test(why)) throw new Ended(SYSTEM_PAGE);
    if (/error page/i.test(why)) throw new Ended("That address didn’t load. Check your connection, then send the task again.");
    // A site opened from a blank tab often sends the person on to a sign-in page at another address.
    throw new Ended(current.start && !current.history.some((step) => step.action !== "navigate")
      ? "The site sent this tab to another address, often a sign-in page. Sign in if it asks, click the VibhavGPT toolbar icon there, then send the task again."
      : "VibhavGPT can’t read this page. Click the VibhavGPT toolbar icon on it, then send the task again.");
  }
  const host = hostOf(snapshot.url);
  if (!host) throw new Ended("VibhavGPT can’t browse this kind of page. The run has ended.");
  if (!current.hosts.has(host)) {
    // Reading it took the browser's own permission. Full Access asks for nothing further.
    if (current.settings.mode !== "full") {
      const answer = await confirmStep(current, {
        title: "The page moved to another site",
        what: `Continue on ${host}?`,
        why: "The run started on a different site. VibhavGPT reads a new site only with your approval.",
        permission: siteAccess(snapshot.url),
      });
      await checkpoint(current);
      if (answer !== "approved") throw new Ended("Stopped. VibhavGPT did not continue on the new site.");
    }
    current.hosts.add(host);
  }
  current.view.site(host);
  return snapshot;
}

async function call(current, route, body, missing) {
  const request = () => fetch(`${API_ORIGIN}/api/extension/browser-agent/${route}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: current.abort.signal,
  });
  let response;
  try {
    response = await request();
    // The server may still be closing the step of a run that was just stopped.
    if (response.status === 409) {
      await sleep(1_500);
      await checkpoint(current);
      response = await request();
    }
  } catch (error) {
    if (error instanceof Ended || current.stopped) throw new Ended();
    throw new Ended("Couldn’t reach VibhavGPT. Check your connection, then send the task again.");
  }
  const answer = await response.json().catch(() => null);
  // A server from before blank tabs refuses the empty picture.
  if (response.status === 400 && answer?.code === "bad_request" && isNewTab(body.snapshot)) {
    throw new Ended("VibhavGPT’s server can’t start from a New Tab yet. Open any website, then send the task.");
  }
  if (response.status === 401) throw new Ended("Please sign in at vibhavgpt.com in this browser first, then send the task again.");
  if (response.status === 404) throw new Ended(missing);
  if (!response.ok) throw new Ended(typeof answer?.error === "string" ? answer.error : `VibhavGPT couldn’t plan this (error ${response.status}).`);
  return answer;
}

async function nextAction(current, snapshot) {
  const body = await call(current, "step", {
    goal: goalWithInstructions(current.goal, current.instructions), history: current.history, snapshot, approvalMode: current.settings.mode, plan: current.plan,
    ...(isNewTab(snapshot) && current.start ? { start: current.start } : {}),
  }, "Auto-Browse isn’t switched on for this copy of the extension.");
  try {
    return parseAction(body, snapshot);
  } catch {
    throw new Ended("VibhavGPT couldn’t plan a safe next step. The run has ended.");
  }
}

async function requestPlan(current, snapshot) {
  const body = await call(current, "plan", { goal: goalWithInstructions(current.goal, current.instructions), snapshot, approvalMode: current.settings.mode },
    "Auto-Browse planning isn’t available: VibhavGPT’s server hasn’t been updated for it yet, or it isn’t switched on for this copy of the extension.");
  try {
    return parsePlan(body);
  } catch {
    throw new Ended("VibhavGPT couldn’t make a plan for this. Try rewording the task.");
  }
}

// Nothing on the page is touched until there is a plan the person approved. Answers false when they turn it down. An instruction
// typed meanwhile replaces the plan with a new one.
async function planTask(current) {
  for (;;) {
    await checkpoint(current);
    if (!current.blank) current.view.status("Reading the page…");
    const snapshot = await observe(current);
    await checkpoint(current);
    const revision = current.revision;
    current.view.status(current.instructions.length ? "Planning again with your instruction…" : "Researching and planning…");
    const plan = await requestPlan(current, snapshot);
    await checkpoint(current);
    if (revision !== current.revision) continue;
    // From a blank tab there is only somewhere to go if the task says where.
    if (current.blank && !plan.start) throw new Ended(current.blank === "hidden" ? ALLOW_TAB : SYSTEM_PAGE);
    const start = current.blank ? plan.start : null;
    // Full Access with plan approval switched off by the person: the plan is shown, and the run goes on.
    if (current.settings.mode === "full" && current.settings.skipPlan) {
      current.view.plan({ ...plan, start }, { mode: "full", approved: true });
    } else {
      const card = current.view.plan({ ...plan, start }, { mode: current.settings.mode, approved: false });
      current.view.status("Waiting for you to approve the plan");
      // Approving the plan is the click the browser needs to grant access to the site it starts on.
      const answer = await waitForAnswer(current, card, { replaceable: true, permission: start ? siteAccess(start) : null });
      await checkpoint(current);
      if (answer === "replaced" || revision !== current.revision) continue;
      if (answer !== "approved") return false;
    }
    current.plan = plan.steps;
    current.start = start;
    if (start) current.hosts.add(hostOf(start));
    return true;
  }
}

// Waits for a page that is loading after a click or a new address.
async function settle(current) {
  await sleep(400);
  for (let waited = 0; waited < 10_000; waited += 200) {
    const tab = await api.tabs.get(current.tabId);
    if (tab.status !== "loading") break;
    await sleep(200);
  }
  await sleep(200);
}

// These two run in the page's own world around a click: a script may open a tab itself, which the browser blocks without saying so.
function watchNewTabs() {
  if (window.vibhavgptTabs) return;
  const original = window.open;
  const opened = [];
  window.vibhavgptTabs = { original, opened };
  window.open = function (address, target, ...rest) {
    if (["_self", "_top", "_parent"].includes(target)) return original.call(this, address, target, ...rest);
    if (address) opened.push(new URL(address, location.href).href);
    return null;
  };
}
function collectNewTabs() {
  const state = window.vibhavgptTabs;
  if (!state) return "";
  window.open = state.original;
  delete window.vibhavgptTabs;
  return state.opened.find((address) => /^https?:/.test(address)) ?? "";
}

async function inPage(current, func) {
  try {
    const [frame] = await api.scripting.executeScript({ target: { tabId: current.tabId }, world: "MAIN", func });
    return frame?.result ?? "";
  } catch {
    return "";
  }
}

/** Does one checked action. Answers { outcome, newTab }, where newTab is the address of a link that wanted another tab. */
async function act(current, action, snapshot) {
  const said = (outcome, newTab = "") => ({ outcome, newTab });
  if (action.action === "wait") {
    await sleep(action.amount);
    return said("Waited.");
  }
  if (action.action === "extract") return said(`Page text: ${snapshot.text}`.slice(0, AGENT_LIMITS.outcomeChars));
  if (action.action === "navigate") {
    await api.tabs.update(current.tabId, { url: action.value });
    await settle(current);
    return said("Opened the address.");
  }
  const clicking = action.action === "click";
  if (clicking) await inPage(current, watchNewTabs);
  let result;
  try {
    const [frame] = await api.scripting.executeScript({
      target: { tabId: current.tabId },
      func: (request) => globalThis.vibhavgptAgent?.perform(request) ?? { ok: false, code: "page_changed" },
      args: [{ snapshotId: snapshot.snapshotId, action, delay: RING_MS }],
    });
    result = frame?.result;
  } catch {
    result = null;
  }
  await settle(current);
  const opened = clicking ? await inPage(current, collectNewTabs) : "";
  const newTab = [result?.newTab, opened].find((address) => hostOf(address)) ?? "";
  if (!result) return said("The page changed while this ran. Check the page before repeating it.", newTab);
  if (result.ok) return said(action.action === "hover" ? "Done. Anything it opened is listed now." : "Done.", newTab);
  return said({
    page_changed: "Not done: the page changed first.",
    disabled: "Not done: the control is disabled.",
    not_typeable: "Not done: that element does not take typing.",
    no_option: "Not done: that choice is not in the list.",
  }[result.code] ?? "Not done.", newTab);
}

// A link that wanted a new tab is reported, and followed only as the approval mode allows. VibhavGPT works in one tab, so following
// opens the address in this one. Another site also needs the browser's permission, which only the person can give.
async function followNewTab(current, address, snapshot, approved) {
  const host = hostOf(address);
  const origins = siteAccess(address);
  const permission = new URL(address).origin !== new URL(snapshot.url).origin && !(await api.permissions.contains({ origins })) ? origins : null;
  if (permission || !(approved || current.settings.mode === "full")) {
    const answer = await confirmStep(current, {
      title: "This link opens a new tab",
      what: `Follow it to ${safeUrl(address, 200)}?`,
      why: `${host === hostOf(snapshot.url) ? "" : `It goes to another site: ${host}. `}VibhavGPT works in one tab, so it would open here.`,
      approveLabel: "Follow it",
      cancelLabel: "Stay here",
      permission,
      replaceable: true,
    });
    await checkpoint(current);
    if (answer !== "approved") return `That link opens a new tab on ${host}. It was not followed: still on this page.`;
  }
  current.hosts.add(host);
  await onItsTab(current);
  await api.tabs.update(current.tabId, { url: address });
  await settle(current);
  return `That link opens a new tab, so it was opened in this one: ${safeUrl(address, 300)}`;
}

// The line shown while an action runs.
export function progressText(action, snapshot) {
  const host = hostOf(snapshot.url);
  const name = action.targetIndex ? snapshot.elements[action.targetIndex - 1]?.name : "";
  const target = name ? `“${name.length > 40 ? `${name.slice(0, 39)}…` : name}”` : "a control";
  return {
    click: `Clicking ${target} on ${host}…`,
    hover: `Pointing at ${target} on ${host}…`,
    type: `Typing into ${target} on ${host}…`,
    select: `Choosing from ${target} on ${host}…`,
    scroll: `Scrolling ${action.value} on ${host}…`,
    navigate: `Opening ${hostOf(action.value)}…`,
    wait: "Waiting for the page…",
    extract: `Reading ${host}…`,
  }[action.action];
}

async function steps(current) {
  // Every request to plan counts towards the limit, including one a new instruction made stale.
  for (let number = 1; number <= AGENT_LIMITS.maxSteps; number += 1) {
    await checkpoint(current);
    if (!current.blank) current.view.status("Reading the page…");
    const snapshot = await observe(current);
    await checkpoint(current);
    const revision = current.revision;
    const replaced = () => revision !== current.revision;
    current.view.status(current.instructions.length ? "Planning with your instruction…" : "Choosing the next step…");
    const action = await nextAction(current, snapshot);
    await checkpoint(current);
    if (replaced()) continue;
    if (action.action === "done") return finish(current, "done", action.summary || action.reason || "Finished.");

    const page = pageForApproval(snapshot, current.start);
    let trigger = approvalFor(current.settings.mode, action, page);
    // The start address was approved with the plan, but without a click the browser has not granted it yet.
    if (isNewTab(snapshot) && action.action === "navigate" && !(await api.permissions.contains({ origins: siteAccess(action.value) }))) {
      trigger = { ...(trigger ?? { code: "site_access", message: `The browser needs your OK before VibhavGPT can use ${hostOf(action.value)}.` }), address: action.value };
    }
    // Full Access with the browser's permission already given has nothing to ask.
    if (trigger?.code === "site_access" && await api.permissions.contains({ origins: siteAccess(trigger.address) })) {
      current.hosts.add(hostOf(trigger.address));
      trigger = null;
    }
    const target = action.targetIndex ? snapshot.elements[action.targetIndex - 1] : null;
    const toNewTab = action.action === "click" && target?.newTab === true;
    if (trigger) {
      const answer = await confirmStep(current, {
        title: "Confirm this step",
        what: action.action === "navigate" ? describeAction(action, snapshot) : `${describeAction(action, snapshot)} on ${hostOf(snapshot.url)}`,
        why: toNewTab ? `${trigger.message} It opens a new tab, which VibhavGPT follows here.` : trigger.message,
        reason: action.reason,
        permission: trigger.address ? siteAccess(trigger.address) : null,
        replaceable: true,
      });
      await checkpoint(current);
      if (replaced()) continue;
      if (answer !== "approved") return finish(current, "cancelled", "Cancelled. VibhavGPT did not take that step.");
      if (trigger.address) current.hosts.add(hostOf(trigger.address));
    }

    await onItsTab(current);
    if (replaced()) continue;
    current.view.status(progressText(action, snapshot));
    const settled = current.view.step({ text: describeAction(action, snapshot), reason: action.reason, host: hostOf(snapshot.url) });
    let { outcome, newTab } = await act(current, action, snapshot);
    // Once it has gone somewhere, the run reads pages as usual.
    if (action.action === "navigate") current.blank = null;
    await checkpoint(current);
    // The approval just given for a link that says it opens a new tab covers following it.
    if (newTab) outcome = await followNewTab(current, newTab, snapshot, Boolean(trigger) && toNewTab);
    await checkpoint(current);
    settled(action.action === "extract" ? "Noted the page text." : outcome);
    current.history.push({
      action: action.action,
      target: target?.name ?? "",
      value: (action.value ?? "").slice(0, 200),
      reason: action.reason,
      outcome,
    });
  }
  return finish(current, "limit", `Stopped after ${AGENT_LIMITS.maxSteps} steps. Send another task to carry on from here.`);
}

// Must be called straight from the click or key press that sent the task: the first thing it does is ask the browser for access,
// which is only allowed then.
export async function startRun(current) {
  current.view.status("Starting… If the browser asks for access to VibhavGPT, choose Allow.");
  try {
    let allowed;
    try {
      // The address Auto-Browse plans with. This stays granted between runs.
      allowed = await api.permissions.request({ origins: siteAccess(API_ORIGIN) });
    } catch (error) {
      console.error(error);
      throw new Ended(`Couldn’t ask for permission to reach VibhavGPT: ${reasonFor(error)}`);
    }
    if (!allowed) throw new Ended("Auto-Browse needs access to VibhavGPT to plan each step. Send the task again and choose Allow.");
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(tab?.id)) throw new Ended("Open a web page, then send the task.");
    if (tab.incognito) throw new Ended("Auto-Browse doesn’t run in private windows.");
    current.tabId = tab.id;
    current.blank = await blankness(tab);
    if (!current.blank) {
      // The browser hides a tab's address until the person has given access to it.
      if (!tab.url) throw new Ended(ALLOW_TAB);
      current.hosts.add(hostOf(tab.url));
      current.view.site(hostOf(tab.url));
    }
    await current.ready;
    if (!(await planTask(current))) return finish(current, "cancelled", "Cancelled. VibhavGPT did nothing on the page.");
    await steps(current);
  } catch (error) {
    if (error instanceof Ended) return finish(current, "error", error.message);
    console.error(error);
    finish(current, "error", /no tab with id/i.test(reasonFor(error)) ? "The run’s tab was closed, so the run stopped."
      : `The run stopped on an unexpected error: ${reasonFor(error)}`);
  }
}
