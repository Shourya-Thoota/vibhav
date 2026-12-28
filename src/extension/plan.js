import { accessError } from "../../frontend/src/access-status.js";
import { maybeCreateChatAllowanceGateway } from "../chat/allowance-gateway.js";
import { callModelWithFallback } from "../chat/providers.js";
import { db } from "../db/client.js";
import { cancelUsageReservation, createUsageTracker, getActiveSubscription, reserveUsage, tierForSubscription } from "../usage/service.js";

// Auto-Browse plans with VibhavGPT Vulcan: what is on a person's screen only goes to the route with the strictest data handling,
// which is part of Pro and Max. Each request, whether for a task's plan or its next step, is metered like one Vulcan message at low
// effort.
const MODEL_KEY = "vesper";
const EFFORT = "low";
const PLANS = new Set(["pro", "max", "paid"]);

export async function planStep({ userId, requestId, messages, signal, operation = "browser_agent_step" }, { database = db, call = callModelWithFallback, gatewayFor = maybeCreateChatAllowanceGateway } = {}) {
  const tier = tierForSubscription(await getActiveSubscription(userId, database));
  if (!PLANS.has(tier)) throw accessError("plan", { feature: "Auto-Browse", requiredPlan: "Pro or Max" });

  const gateway = await gatewayFor({ userId, modelKey: MODEL_KEY, requestId, signal });
  if (gateway) await gateway.preflight();
  // The same admission a chat message takes (plan, throttles, limits), held before anything is sent. It is released afterwards
  // because the call itself is recorded by the gateway or the usage tracker.
  const admission = await reserveUsage(userId, MODEL_KEY, EFFORT, 0, database, new Date(), { enforceLimits: !gateway, enforceThrottles: true });
  try {
    const options = {
      maxTokens: 4_000, reasoning: admission.providerEffort, responseFormat: { type: "json_object" },
      timeoutMs: 45_000, overallTimeoutMs: 60_000, signal, requestId,
    };
    const result = gateway
      ? await gateway.call({ purpose: "generation", messages, stream: false, options })
      : await call(MODEL_KEY, messages, undefined, {
        ...options,
        usageTracker: createUsageTracker(userId, MODEL_KEY, EFFORT, database, { requestId, operation }),
      });
    return String(result.data?.choices?.[0]?.message?.content ?? "");
  } finally {
    await cancelUsageReservation(admission.id, admission.creditReservationId, database, { confirmedZeroUsage: true });
  }
}
