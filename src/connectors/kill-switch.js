// Turning a connector or one of its tools off everywhere, at once, without a deploy (2026-11-28).
//
// A row in connector_kill_switches (drizzle/0057) turns a target off for every account:
//   target "connector:<id>"  the whole connector, e.g. "connector:slack"
//   target "tool:<name>"     one tool, by the app's tool name or the provider's slug, e.g. "tool:gmail_send_email"
// Rows are set with scripts/connector-kill-switch.mjs (it writes the database the running servers read), and every server picks a change up
// within CACHE_MS. CONNECTOR_KILL_SWITCHES (comma-separated targets) is a fallback that needs a restart. A turned-off tool is left out of the
// tools the model is offered, refused before an approval card is made, and refused again at dispatch, so an approval made before the switch
// was flipped does not run either.
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { connectorKillSwitches } from "../db/schema.js";
import { safeErrorSummary } from "./log-safe.js";

const CACHE_MS = 15_000;
let activeDb = db;
let cache = { at: 0, targets: new Set() };
let loading = null;

export function setKillSwitchDbForTest(client) {
  activeDb = client;
  clearKillSwitchCacheForTest();
}
export function clearKillSwitchCacheForTest() {
  cache = { at: 0, targets: new Set() };
  loading = null;
}

const normalize = (target) => String(target ?? "").trim().toLowerCase();
export const connectorTarget = (id) => `connector:${normalize(id)}`;
export const toolTarget = (name) => `tool:${normalize(name)}`;
export const isKillSwitchTarget = (value) => /^(?:connector|tool):[a-z0-9_.-]{1,120}$/.test(normalize(value));

function envTargets() {
  return String(process.env.CONNECTOR_KILL_SWITCHES ?? "").split(",").map(normalize).filter(isKillSwitchTarget);
}

async function loadTargets() {
  if (Date.now() - cache.at < CACHE_MS) return cache.targets;
  loading ??= (async () => {
    try {
      const rows = await activeDb.select({ target: connectorKillSwitches.target }).from(connectorKillSwitches).where(eq(connectorKillSwitches.disabled, true));
      cache = { at: Date.now(), targets: new Set(rows.map((row) => normalize(row.target))) };
    } catch (error) {
      // The last known list stays in force; a database that cannot be read does not turn every switch back on.
      console.warn(JSON.stringify({ event: "connector_kill_switch_read_failed", ...safeErrorSummary(error) }));
      cache = { ...cache, at: Date.now() };
    } finally {
      loading = null;
    }
    return cache.targets;
  })();
  return loading;
}

/** Every target turned off now: the database's rows and the environment fallback. */
export async function killedTargets() {
  return new Set([...(await loadTargets()), ...envTargets()]);
}

/** Whether a connector, or this tool (by app name or provider slug), is turned off. */
export async function isTurnedOff({ connectorId = null, toolNames = [] } = {}) {
  const killed = await killedTargets();
  if (!killed.size) return false;
  if (connectorId && killed.has(connectorTarget(connectorId))) return true;
  return toolNames.filter(Boolean).some((name) => killed.has(toolTarget(name)));
}

/** The refusal for a turned-off connector or tool, or null when it may run. */
export async function killSwitchBlock({ connectorId = null, toolNames = [], label = "This connector" } = {}) {
  if (!(await isTurnedOff({ connectorId, toolNames }))) return null;
  return { code: "connector_turned_off", message: `${label} is turned off for now, so nothing was run. Try again later.` };
}

/** Sets or clears a switch (used by scripts/connector-kill-switch.mjs and tests). */
export async function setKillSwitch(target, { disabled = true, reason = null } = {}) {
  const value = normalize(target);
  if (!isKillSwitchTarget(value)) throw new Error(`Not a kill-switch target: ${target}. Use connector:<id> or tool:<name>.`);
  await activeDb
    .insert(connectorKillSwitches)
    .values({ target: value, disabled: Boolean(disabled), reason: reason ? String(reason).slice(0, 300) : null, updatedAt: new Date() })
    .onConflictDoUpdate({ target: connectorKillSwitches.target, set: { disabled: Boolean(disabled), reason: reason ? String(reason).slice(0, 300) : null, updatedAt: new Date() } });
  clearKillSwitchCacheForTest();
}

/** Every switch row, for the script's list command. */
export async function listKillSwitches() {
  return activeDb.select().from(connectorKillSwitches);
}
