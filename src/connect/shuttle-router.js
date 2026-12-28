import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import express from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { config } from "../config.js";
import { pool } from "../db/client.js";
import {
  loadOptionalSession,
  requireSession,
} from "../middleware/require-session.js";
import { shuttleSubscriptionFor } from "./shuttle-subscription.js";

// Sign in with VibhavGPT for Shuttle and LumaLoop. A signed-in person clicks
// Allow on the existing connect consent page; that page calls these
// routes when the state starts with "shuttle-" or "lumaloop-". The page issues
// a two-minute, single-use code, sent only to the configured callback. Each
// app's server redeems it here with the shared secret. The routes do not exist
// (404) until both settings are present. No code, state or secret is ever
// logged.
export const CODE_TTL_MINUTES = 2;
export const STATE_PATTERN = /^shuttle-[A-Za-z0-9_-]{35}$/;
export const LUMALOOP_STATE_PATTERN = /^lumaloop-[A-Za-z0-9_-]{34}$/;
export const CONNECT_STATE_PATTERN =
  /^(?:shuttle-[A-Za-z0-9_-]{35}|lumaloop-[A-Za-z0-9_-]{34})$/;
export const TOKEN_LIMIT_PER_MINUTE = 30;
export const BAD_CODE_LIMIT_PER_MINUTE = 5;
export const APPROVE_LIMIT_PER_MINUTE = 10;
export const ACCOUNT_LIMIT_PER_MINUTE = 120;

const sha256 = (value) =>
  createHash("sha256").update(value).digest("hex");
// A UTC ISO timestamp, or null when the value is missing or unreadable.
const asIso = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
const noStore = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

function linkSettings() {
  const secret = (process.env.SHUTTLE_LINK_SECRET || "").trim();
  const callbackUrl = (process.env.SHUTTLE_LINK_CALLBACK_URL || "").trim();
  if (secret.length < 32 || !callbackUrl) return null;
  try {
    const url = new URL(callbackUrl);
    const local =
      url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && local)
    ) {
      return null;
    }
    return { secret, callbackUrl: url.href };
  } catch {
    return null;
  }
}

function secretMatches(header, secret) {
  const match = /^Bearer (.+)$/.exec(header ?? "");
  // Hashing first gives both sides one length, so the comparison is constant
  // time.
  return (
    Boolean(match) &&
    timingSafeEqual(
      Buffer.from(sha256(match[1]), "hex"),
      Buffer.from(sha256(secret), "hex"),
    )
  );
}

const limiter = (options) =>
  rateLimit({
    windowMs: 60 * 1000,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    ...options,
  });

// The table is created once, on first use. This keeps the connector dark on
// deployments without the settings and avoids a migration for a table only
// this route reads.
let tableReady;
function ensureTable() {
  if (!tableReady) {
    tableReady = pool
      .query(`
        CREATE TABLE IF NOT EXISTS shuttle_link_codes (
          code_hash TEXT PRIMARY KEY,
          state_hash TEXT NOT NULL,
          user_id TEXT NOT NULL,
          auth_time TIMESTAMPTZ,
          expires_at TIMESTAMPTZ NOT NULL,
          used_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS shuttle_link_codes_expires_at_idx
          ON shuttle_link_codes (expires_at);
        ALTER TABLE shuttle_link_codes
          ADD COLUMN IF NOT EXISTS auth_time TIMESTAMPTZ;
      `)
      .catch((error) => {
        // Another replica may have created the table between our check and
        // DDL.
        if (error?.code === "42P07" || error?.code === "23505") return;
        tableReady = undefined;
        throw error;
      });
  }
  return tableReady;
}

async function accountWithPlan(userId) {
  const { rows: users } = await pool.query(
    'SELECT id, email, name FROM "user" WHERE id = $1 LIMIT 1',
    [userId],
  );
  const user = users[0];
  if (!user) return null;

  let row = null;
  // Billing is a display detail here; an unavailable table must not block
  // sign-in.
  try {
    const { rows } = await pool.query(
      `SELECT tier, status, current_period_ends_at, billing_source,
              provider_purchase_token_hash
         FROM subscriptions
        WHERE user_id = $1
        ORDER BY updated_at DESC
        LIMIT 1`,
      [userId],
    );
    row = rows[0] ?? null;
  } catch {
    // Keep the Free default.
  }

  return {
    id: user.id,
    // Shuttle needs the account standing at the top level. VibhavGPT hard
    // deletes an account (the row is gone) and has no suspension state, so an
    // existing row is active. A deleted account is never reported active: the
    // caller gets not found instead.
    account_status: "active",
    email: user.email ?? "",
    name: user.name ?? "",
    ...shuttleSubscriptionFor({ row, user }),
  };
}

export function createShuttleConnectRouter() {
  const router = express.Router();
  const approveLimiter = limiter({
    limit: APPROVE_LIMIT_PER_MINUTE,
    keyGenerator: (req) => `user:${req.authSession.user.id}`,
    message: { error: "Please wait a moment before trying again." },
  });
  const tokenLimiter = limiter({
    limit: TOKEN_LIMIT_PER_MINUTE,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
    message: { error: "rate_limited" },
  });
  const accountLimiter = limiter({
    limit: ACCOUNT_LIMIT_PER_MINUTE,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
    message: { error: "rate_limited" },
  });
  // Counts only failed exchanges, so guessing codes stops after five a minute.
  const badCodeLimiter = limiter({
    limit: BAD_CODE_LIMIT_PER_MINUTE,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
    message: { error: "rate_limited" },
  });

  router.use(noStore, (req, res, next) => {
    req.shuttleLink = linkSettings();
    return req.shuttleLink
      ? next()
      : res.status(404).json({ error: "Not found." });
  });

  // For the consent page's own display. Answers only VibhavGPT's origins
  // (CORS).
  router.get("/", loadOptionalSession, (req, res) => {
    const user = req.authSession?.user;
    const callbackUrl = req.shuttleLink.callbackUrl;
    if (!user) return res.json({ signedIn: false, callbackUrl });
    return res.json({
      signedIn: true,
      name: user.name ?? "",
      email: user.email,
      callbackUrl,
    });
  });

  router.post(
    "/approve",
    requireSession,
    (req, res, next) => {
      if (!config.clientOrigins.includes(req.get("origin"))) {
        return res
          .status(403)
          .json({ error: "This request must come from VibhavOS." });
      }
      if (!req.is("application/json")) {
        return res.status(415).json({ error: "Send JSON." });
      }
      return next();
    },
    approveLimiter,
    async (req, res, next) => {
      try {
        const { user } = req.authSession;
        const state = req.body?.state;
        // Name LumaLoop by prefix so even a malformed LumaLoop link says
        // LumaLoop.
        const lumaLoop =
          typeof state === "string" && state.startsWith("lumaloop-");
        if (user.emailVerified !== true) {
          return res.status(403).json({
            error: `Verify your email before connecting ${lumaLoop ? "LumaLoop" : "Shuttle"}.`,
            code: "email-unverified",
          });
        }
        if (typeof state !== "string" || !CONNECT_STATE_PATTERN.test(state)) {
          return res.status(400).json({
            error: `This connect link is invalid. Start again from ${lumaLoop ? "LumaLoop" : "Shuttle"}.`,
            code: "invalid-state",
          });
        }

        const code = randomBytes(32).toString("base64url");
        // The session's creation time is when this person actually
        // authenticated. Reusing an existing session keeps its original time;
        // redeeming a code never invents a new one.
        const authTime = new Date(req.authSession.session?.createdAt ?? NaN);
        await ensureTable();
        await pool.query(
          "DELETE FROM shuttle_link_codes WHERE expires_at < now()",
        );
        await pool.query(
          `INSERT INTO shuttle_link_codes (code_hash, state_hash, user_id, auth_time, expires_at)
           VALUES ($1, $2, $3, $4, now() + interval '${CODE_TTL_MINUTES} minutes')`,
          [
            sha256(code),
            sha256(state),
            user.id,
            Number.isNaN(authTime.getTime()) ? null : authTime,
          ],
        );

        // The destination is the configured callback, never anything in the
        // request.
        const redirectUrl = new URL(req.shuttleLink.callbackUrl);
        redirectUrl.searchParams.set("code", code);
        redirectUrl.searchParams.set("state", state);
        return res.json({ redirectUrl: redirectUrl.href });
      } catch (error) {
        return next(error);
      }
    },
  );

  // Server to server only: the app's backend, never a browser.
  router.post(
    "/token",
    tokenLimiter,
    badCodeLimiter,
    async (req, res, next) => {
      try {
        if (req.get("origin") !== undefined) {
          return res.status(403).json({ error: "forbidden" });
        }
        if (
          !secretMatches(
            req.get("authorization"),
            req.shuttleLink.secret,
          )
        ) {
          return res.status(401).json({ error: "unauthorized" });
        }
        const { code, state } = req.body ?? {};
        const invalid = () =>
          res.status(400).json({ error: "invalid_grant" });
        if (
          typeof code !== "string" ||
          typeof state !== "string" ||
          !code ||
          !CONNECT_STATE_PATTERN.test(state)
        ) {
          return invalid();
        }

        await ensureTable();
        const { rows } = await pool.query(
          `UPDATE shuttle_link_codes SET used_at = now()
           WHERE code_hash = $1 AND state_hash = $2
             AND used_at IS NULL AND expires_at > now()
           RETURNING user_id, auth_time`,
          [sha256(code), sha256(state)],
        );
        if (!rows[0]) return invalid();

        const account = await accountWithPlan(rows[0].user_id);
        if (!account) return invalid();
        return res.json({
          ...account,
          auth_time: asIso(rows[0].auth_time),
        });
      } catch (error) {
        return next(error);
      }
    },
  );

  // Server to server only. The app's backend asks for the current plan and
  // status, so a plan change is not stale until the next sign-in.
  router.post("/account", accountLimiter, async (req, res, next) => {
    try {
      if (req.get("origin") !== undefined) {
        return res.status(403).json({ error: "forbidden" });
      }
      if (
        !secretMatches(
          req.get("authorization"),
          req.shuttleLink.secret,
        )
      ) {
        return res.status(401).json({ error: "unauthorized" });
      }
      if (!req.is("application/json")) {
        return res.status(415).json({ error: "Send JSON." });
      }
      const { id } = req.body ?? {};
      if (typeof id !== "string" || id.length < 1 || id.length > 200) {
        return res.status(400).json({ error: "invalid_account" });
      }
      const account = await accountWithPlan(id);
      if (!account) {
        return res.status(404).json({ error: "account_not_found" });
      }
      return res.json(account);
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

export const shuttleConnectRouter = createShuttleConnectRouter();
