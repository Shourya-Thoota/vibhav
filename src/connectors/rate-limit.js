// Limits on how often one person's connector calls reach a provider (2026-11-28): one budget across all their connectors and one per
// connector, each a sliding one-minute window. Every provider call passes executeComposioTool, which checks both before anything is sent.
// The counts live in this process (as the chat abuse guard's do), so with several servers each enforces its own window; that bounds a runaway
// loop or a scripted burst, which is what this is for. Limits come from the environment and can be changed without a code change:
//   CONNECTOR_RATE_PER_USER_PER_MINUTE       default 60
//   CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE  default 30
const WINDOW_MS = 60_000;
const DEFAULTS = Object.freeze({ perUser: 60, perConnector: 30 });

const readLimit = (name, fallback) => {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
export function connectorRateLimits() {
  return {
    perUser: readLimit("CONNECTOR_RATE_PER_USER_PER_MINUTE", DEFAULTS.perUser),
    perConnector: readLimit("CONNECTOR_RATE_PER_CONNECTOR_PER_MINUTE", DEFAULTS.perConnector),
  };
}

const windows = new Map();
let sweepAt = 0;

function recent(key, now) {
  const list = (windows.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
  windows.set(key, list);
  return list;
}

function sweep(now) {
  if (now - sweepAt < WINDOW_MS) return;
  sweepAt = now;
  for (const [key, list] of windows) if (!list.some((at) => now - at < WINDOW_MS)) windows.delete(key);
}

/**
 * Counts one call for this person and connector if both budgets allow it. Returns null when it may run, or the refusal (with how long until a
 * slot frees) when either budget for the last minute is spent. A refused call is not counted.
 */
export function takeConnectorCall({ userId, connectorId = null, label = "This connector", now = Date.now() } = {}) {
  if (!userId) return null;
  sweep(now);
  const { perUser, perConnector } = connectorRateLimits();
  const userKey = `u:${userId}`;
  const connectorKey = `c:${userId}:${connectorId ?? "unknown"}`;
  const userCalls = recent(userKey, now);
  const connectorCalls = recent(connectorKey, now);
  const full = userCalls.length >= perUser ? userCalls : connectorCalls.length >= perConnector ? connectorCalls : null;
  if (full) {
    const retryAfterSeconds = Math.max(1, Math.ceil((WINDOW_MS - (now - full[0])) / 1000));
    const scope = full === userCalls ? "connectors" : label;
    return {
      code: "connector_rate_limited",
      retryAfterSeconds,
      message: `You've made a lot of ${scope} requests in the last minute, so this one wasn't sent. Try again in about ${retryAfterSeconds} seconds.`,
    };
  }
  userCalls.push(now);
  connectorCalls.push(now);
  return null;
}

export function resetConnectorRateLimitsForTest() {
  windows.clear();
  sweepAt = 0;
}
