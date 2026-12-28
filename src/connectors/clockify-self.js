// The connected person's own Clockify user id (2026-11-29).
//
// Clockify's time-entry list and its two bulk time-entry tools take a user id. The model is never trusted with it: the app first reads who
// the connected account is (CLOCKIFY_GET_CURRENTLY_LOGGED_IN_USER_INFO, a read with no inputs) and sets the id itself, so a request can only
// ever reach the person's own time entries. If the account's id can't be read, nothing else is run.

import { CLOCKIFY_SELF_TOOLS } from "./batch-0-tools.js";

export const CLOCKIFY_WHO_AM_I = "clockify_get_currently_logged_in_user_info";

export class ClockifySelfError extends Error {
  constructor() {
    super("Clockify didn't say which account is connected, so nothing was run. Try again in a moment.");
    this.code = "clockify_user_unknown";
  }
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The user object out of whatever envelope the provider wraps it in. */
function userRecord(payload) {
  let value = payload;
  for (let depth = 0; depth < 4 && value && typeof value === "object"; depth += 1) {
    if (typeof value.id === "string" && (value.email !== undefined || value.activeWorkspace !== undefined || value.defaultWorkspace !== undefined || value.name !== undefined)) return value;
    value = value.data ?? value.response_data ?? value.result ?? null;
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return null; }
    }
  }
  return null;
}

/** Whether this tool needs the connected user's own id. */
export const needsClockifySelf = (name) => CLOCKIFY_SELF_TOOLS.has(String(name ?? ""));

/**
 * The arguments with the connected user's own id set, and the workspace defaulted to theirs when none was named. `execute(toolName, params)`
 * runs one provider action for this person (their own verified account). Any user id the model sent is replaced.
 */
export async function withClockifySelf(execute, providerArgs = {}) {
  const user = userRecord(await execute(CLOCKIFY_WHO_AM_I, {}));
  if (!user || !ID.test(user.id)) throw new ClockifySelfError();
  const { userId: _ignored, ...rest } = providerArgs || {};
  const workspace = rest.workspaceId || user.activeWorkspace || user.defaultWorkspace || null;
  return { ...rest, ...(workspace ? { workspaceId: workspace } : {}), userId: user.id };
}
