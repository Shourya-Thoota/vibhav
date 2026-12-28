import {createHmac} from "node:crypto";
import {eq, sql} from "drizzle-orm";
import {config} from "../config.js";
import {searchUsage} from "../db/schema.js";

// Brave Search plan, $5 per 1,000 successful requests. Gross usage, not
// a claim about the net balance after provider grants or adjustments.
export const RATE_MICROS = 5000;
const deny = code => Object.assign(new Error("Search usage limit"), {code});
const hash = parts => createHmac("sha256",config.authSecret).update(JSON.stringify(["brave",...parts])).digest("hex");

export async function reserveSearch({userId,conversationId,endpoint}, database) {
  if (!userId || !config.authSecret) throw deny("unavailable");
  const limit = config.braveSearchBudget;
  if (!Number.isSafeInteger(limit) || limit < RATE_MICROS) throw deny("spend");
  const db = database ?? (await import("../db/client.js")).db;
  const accountHash = hash([userId]);
  const scopeHash = hash([userId, conversationId || "standalone"]);
  const id = await db.transaction(async tx=>{
    // Serialize the short reservation only, across workers. No network I/O
    // under the lock. An interrupted/unknown dispatch retains its full hold.
    await tx.execute(sql.raw("SELECT pg_advisory_xact_lock(674291200)"));
    const [totals] = await tx.select({
      held:sql.raw("coalesce(sum(coalesce(cost_micros,rate_micros)),0)"),
      account:sql`count(*) filter (where account_hash = ${accountHash} and created_at >= now() - interval '24 hours')`,
      scope:sql`count(*) filter (where scope_hash = ${scopeHash} and created_at >= now() - interval '24 hours')`,
    }).from(searchUsage);
    if (Number(totals.held)+RATE_MICROS > limit) throw deny("spend");
    if (Number(totals.account)>=90 || Number(totals.scope)>=30) throw deny("conversation");
    const [row] = await tx.insert(searchUsage).values({accountHash,scopeHash,endpoint,
      state:"pending", rateMicros:RATE_MICROS}).returning({id:searchUsage.id});
    return row.id;
  });
  return async status=>{
    const success = status>=200 && status<300;
    const state = success ? "success" : status ? "failed" : "unknown";
    await db.update(searchUsage).set({state,httpStatus:status??null,
      costMicros:success ? RATE_MICROS : status ? 0 : null}).where(eq(searchUsage.id,id));
  };
}
