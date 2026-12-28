// Auto-Browse for the VibhavGPT browser extension, at /api/extension/browser-agent. Two routes. /plan: given the person's goal and
// a picture of the page, it answers with a short plan for them to approve, after a web search about the site when the planner needs
// one. /step: given the goal, the steps so far and the page, it answers with a single checked action, marked for approval according
// to the person's approval mode. The extension performs it; this server never touches a page, and nothing from the page is stored or
// logged.
//
// Off (404) until BROWSER_EXTENSION_IDS names the extension. Mounted before the app-wide cors() and body parsers because it answers
// its own preflight requests, for those extension origins and this route only.
import { createHash, randomUUID } from "node:crypto";
import express from "express";
import rateLimit from "express-rate-limit";
import { accessPayload, accessStatus } from "../../frontend/src/access-status.js";
import {
  ACTIONS, AGENT_LIMITS, APPROVAL_MODES, AgentFormatError, approvalFor, isNewTab, pageForApproval, parseAction, parsePlan, parseSnapshot, startAddress,
} from "../../browser-extension/shared/agent-policy.js";
import { createAgreementsGate } from "../account/agreements.js";
import { checkModeration, moderationRefusal } from "../chat/moderation.js";
import { db } from "../db/client.js";
import { vendorNamePattern } from "../memory/service.js";
import { requireSession } from "../middleware/require-session.js";
import { extensionOrigins } from "./origin.js";
import { planStep } from "./plan.js";
import { buildAgentMessages, buildPlanMessages } from "./prompt.js";
import { searchInterface, uiSearchQuery } from "./research.js";

const UNPLANNABLE = "VibhavGPT couldn't plan a safe next step. Try rewording the goal.";
const HISTORY_KEYS = { target: AGENT_LIMITS.nameChars, value: 200, reason: AGENT_LIMITS.reasonChars, outcome: AGENT_LIMITS.outcomeChars };

class BadRequest extends Error {}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// What both routes take: the goal, the page and the approval mode. An extension from before the modes sends none: that is "smart".
function parseCommon(body, keys, expected) {
  if (!isObject(body) || Object.keys(body).some((key) => !keys.includes(key))) throw new BadRequest(expected);
  const goal = typeof body.goal === "string" ? body.goal.trim() : "";
  if (!goal || goal.length > AGENT_LIMITS.goalChars) throw new BadRequest(`Describe the task in up to ${AGENT_LIMITS.goalChars} characters.`);
  const mode = body.approvalMode ?? "smart";
  if (!APPROVAL_MODES.includes(mode)) throw new BadRequest("approvalMode is not one this server knows.");
  let snapshot;
  try {
    snapshot = parseSnapshot(body.snapshot);
  } catch (error) {
    if (error instanceof AgentFormatError) throw new BadRequest("That page couldn't be read.");
    throw error;
  }
  return { goal, mode, snapshot };
}

const parsePlanRequest = (body) => parseCommon(body, ["goal", "snapshot", "approvalMode"], "Send a goal and snapshot.");

function parseStepRequest(body) {
  const common = parseCommon(body, ["goal", "history", "snapshot", "approvalMode", "plan", "start"], "Send a goal, history and snapshot.");
  if (!Array.isArray(body.history)) throw new BadRequest("history must be a list.");
  if (body.history.length >= AGENT_LIMITS.maxSteps) throw new BadRequest(`A run has at most ${AGENT_LIMITS.maxSteps} steps.`);
  const history = body.history.map((entry) => {
    if (!isObject(entry) || !ACTIONS.includes(entry.action) || Object.keys(entry).some((key) => key !== "action" && !(key in HISTORY_KEYS))) throw new BadRequest("history has an invalid step.");
    for (const [key, limit] of Object.entries(HISTORY_KEYS)) {
      if (entry[key] !== undefined && (typeof entry[key] !== "string" || entry[key].length > limit)) throw new BadRequest("history has an invalid step.");
    }
    return entry;
  });
  const plan = body.plan ?? [];
  if (!Array.isArray(plan) || plan.length > AGENT_LIMITS.planSteps || plan.some((line) => typeof line !== "string" || line.length > AGENT_LIMITS.planLineChars)) throw new BadRequest("plan is not one this server made.");
  // The address the person approved with the plan, for a task that started on a blank tab.
  const start = body.start === undefined || body.start === null ? null : startAddress(body.start);
  if (body.start && !start) throw new BadRequest("start is not an address this server made.");
  return { ...common, history, plan, start };
}

// One JSON object, with nothing around it but the code fence or thinking tags some replies carry.
function parseReply(reply) {
  const body = String(reply).replace(/<think>[\s\S]*?<\/think>/g, "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(body); } catch { throw new AgentFormatError("The reply was not JSON."); }
}

// VibhavGPT names no supplier about itself. A name the goal or the page already uses is the subject of the task and is kept.
function ownName(value, context) {
  const pattern = vendorNamePattern();
  if (!value || !pattern) return value;
  return value.replace(new RegExp(pattern.source, "gi"), (term) => (context.includes(term.toLowerCase()) ? term : "VibhavGPT"));
}

export function createBrowserAgentRouter({
  env = process.env, database = db, session = requireSession,
  plan = planStep, moderate = checkModeration, research = searchInterface, stepsPerMinute = 30,
} = {}) {
  const router = express.Router();
  const busy = new Set();
  // A run sends the same goal with every step; it is screened once.
  const screened = new Map();

  router.use((req, res, next) => {
    const origins = extensionOrigins(env);
    if (!origins.size) return res.status(404).json({ error: "Not found." });
    res.set("Cache-Control", "private, no-store");
    res.vary("Cookie");
    res.vary("Origin");
    const origin = req.get("origin");
    const allowed = origins.has(origin);
    if (allowed) res.set({ "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true", "Access-Control-Expose-Headers": "Retry-After" });
    if (req.method === "OPTIONS") {
      if (!allowed) return res.status(403).json({ error: "This address can't be used from there.", code: "wrong_origin" });
      return res.set({ "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" }).status(204).end();
    }
    if (!allowed) return res.status(403).json({ error: "Auto-Browse works from the VibhavGPT extension.", code: "wrong_origin" });
    return next();
  });

  router.use(session, createAgreementsGate({ database, session: (_req, _res, next) => next() }));

  const limit = rateLimit({
    windowMs: 60_000, limit: stepsPerMinute, standardHeaders: "draft-8", legacyHeaders: false, keyGenerator: (req) => `user:${req.authSession.user.id}`,
    message: { error: "That's a lot of steps at once. Wait a moment and try again.", code: "rate_limited" },
  });

  async function screen(userId, goal, requestId) {
    const key = `${userId}:${createHash("sha256").update(goal).digest("hex")}`;
    const known = screened.get(key);
    if (known && known.until > Date.now()) return known.result;
    const result = await moderate(goal, { userId, requestId });
    if (screened.size >= 500) screened.delete(screened.keys().next().value);
    screened.set(key, { result, until: Date.now() + 10 * 60_000 });
    return result;
  }

  const jsonOnly = (req, res, next) => (req.is("application/json") ? next() : res.status(415).json({ error: "Send JSON.", code: "json_required" }));

  // One request at a time per account, its goal screened, and a failure that never quotes the page.
  const planner = (parse, answer) => [limit, jsonOnly, express.json({ limit: "512kb" }), async (req, res) => {
    const userId = req.authSession.user.id;
    if (busy.has(userId)) return res.status(409).json({ error: "A step is already being planned.", code: "busy" });
    busy.add(userId);
    const controller = new AbortController();
    // The response's close, not the request's: the request closes as soon as its body has been read.
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });
    const requestId = randomUUID();
    try {
      const request = parse(req.body);
      const verdict = await screen(userId, request.goal, requestId);
      if (verdict.flagged) return res.status(400).json({ error: moderationRefusal(verdict.category), code: "goal_refused" });
      return res.json(await answer(request, { userId, requestId, signal: controller.signal }));
    } catch (error) {
      if (error instanceof BadRequest) return res.status(400).json({ error: error.message, code: "bad_request" });
      if (error instanceof AgentFormatError) return res.status(502).json({ error: UNPLANNABLE, code: "unplannable" });
      if (accessStatus(error)) return res.status(error.status ?? 403).json(accessPayload(error));
      if (error?.code === "inference-unavailable" || error?.status === 429) return res.status(error.status ?? 503).json({ error: error.message, code: error.code });
      // Names and codes only: a message could quote what was on the page.
      console.error(JSON.stringify({ event: "browser_agent_step_failed", requestId, errorType: error?.name ?? "Error", code: String(error?.code ?? "") }));
      return res.status(500).json({ error: "Something went wrong. Try again.", code: "step_failed" });
    } finally {
      busy.delete(userId);
    }
  }];

  const pageWords = (goal, snapshot) => JSON.stringify([goal, snapshot.url, snapshot.title, snapshot.text, snapshot.elements.map((element) => element.name)]).toLowerCase();

  router.post("/plan", planner(parsePlanRequest, async ({ goal, snapshot }, { userId, requestId, signal }) => {
    const ask = async (id, notes) => parsePlan(parseReply(await plan({ userId, requestId: id, signal, operation: "browser_agent_plan", messages: buildPlanMessages({ goal, snapshot, notes }) })));
    let drafted = await ask(requestId);
    let searched = null;
    const query = drafted.search ? uiSearchQuery(drafted.search, { goal, url: snapshot.url }) : "";
    if (query) {
      const notes = await research(query, { userId, requestId, signal });
      if (notes.length) {
        try {
          drafted = await ask(randomUUID(), notes);
          searched = query;
        } catch (error) {
          if (signal.aborted) throw error;
          // The plan made from the page alone still stands.
          console.error(JSON.stringify({ event: "browser_agent_replan_failed", requestId, errorType: error?.name ?? "Error" }));
        }
      }
    }
    const context = pageWords(goal, snapshot);
    return {
      steps: drafted.steps.map((line) => ownName(line, context)), sensitive: drafted.sensitive.map((line) => ownName(line, context)), search: searched,
      // Sent only for a blank tab: an extension from before this refuses fields it does not know.
      ...(isNewTab(snapshot) ? { start: drafted.start ?? null } : {}),
    };
  }));

  router.post("/step", planner(parseStepRequest, async ({ goal, mode, history, plan: approved, snapshot, start }, { userId, requestId, signal }) => {
    const reply = await plan({ userId, requestId, messages: buildAgentMessages({ goal, history, snapshot, plan: approved, start }), signal });
    const action = parseAction(parseReply(reply), snapshot);
    const context = pageWords(goal, snapshot);
    return {
      ...action,
      reason: ownName(action.reason, context),
      summary: ownName(action.summary, context),
      // The model can ask for approval; it can never waive one. Only the person's own Full Access mode sets it aside.
      requiresApproval: mode !== "full" && Boolean(approvalFor(mode, action, pageForApproval(snapshot, start))),
    };
  }));

  // A body that isn't JSON, or is too large, is refused without echoing it.
  router.use((error, _req, res, next) => {
    if (typeof error?.type !== "string") return next(error);
    return res.status(error.status ?? 400).json({ error: "That request couldn't be read.", code: "bad_request" });
  });

  return router;
}
