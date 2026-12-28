import { Router } from "express";
import express from "express";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountPreferences } from "../db/schema.js";
import { requireSession } from "../middleware/require-session.js";
import { getCurrentUsage } from "../usage/service.js";
import {
  BUDDY_DEFAULT_NAME, BUDDY_NAME_NOT_ALLOWED, BUDDY_VERSION, DEFAULT_BUDDY, buddyNameIssue, normalizeBuddy, validateBuddyChange,
} from "../../frontend/src/buddy/buddy-model.js";
import { BUDDY_PROFILE_VERSION, EMPTY_BUDDY_PROFILE, normalizeBuddyProfile, validateBuddyProfileChange } from "../../frontend/src/buddy/buddy-profile.js";
import { checkDisplayName, reviewDisplayName } from "../security/display-name.js";
import { agreementStatus, loadAgreements } from "../account/agreements.js";

// /api/me/preferences: the settings that follow a person between devices (the accent colour, the sidebar, the image watermark, the
// buddy and the buddy's opt-in personalization).
// The account is always the verified session's; nothing in a request can name another. Reads and writes touch only this
// person's one row.

export const ACCENT_IDS = ["cerulean", "nebula", "pine", "ember", "amber"];
// The sidebar items a person may hide (Settings > Sidebar). New chat, search and the account menu always stay, so the app stays usable.
export const SIDEBAR_ITEM_IDS = ["library", "memory", "billing", "extensions", "apps", "sources", "merch", "projects"];
const sidebarHidden = (value) => (Array.isArray(value) ? [...new Set(value.filter((id) => SIDEBAR_ITEM_IDS.includes(id)))] : []);

const noStore = (res) => res.set({ "Cache-Control": "private, no-store", Vary: "Cookie" });

export async function loadPreferences(userId, database = db) {
  const [row] = await database.select().from(accountPreferences).where(eq(accountPreferences.userId, userId)).limit(1);
  return row ?? null;
}

// The image watermark (src/generation/watermark.js): always on for the Free plan, which cannot change it; optional and off by default on
// paid plans. The response says which, so Settings shows a locked switch on Free; delivery enforces it either way.
export const watermarkLocked = (tier) => !tier || tier === "free";

/**
 * The buddy as it may be shown and used (Batch 4, #21). A saved name that the name check now refuses (saved before the check existed, or
 * caught by a later word list) is withheld: the default name is shown and used in its place, and `withheld` says so, so Settings can ask
 * for a new one. Nothing is deleted: the shape, colour and on/off stay as saved, and the stored name is replaced only when the person
 * saves a new one.
 */
export function shownBuddy(raw) {
  const buddy = normalizeBuddy(raw);
  const withheld = buddy.name !== BUDDY_DEFAULT_NAME && !checkDisplayName(buddy.name).allowed;
  return { buddy: withheld ? { ...buddy, name: BUDDY_DEFAULT_NAME } : buddy, withheld };
}

export const preferencesResponse = (row, tier = "free") => ({
  accent: ACCENT_IDS.includes(row?.accent) ? row.accent : null,
  sidebarHidden: sidebarHidden(row?.sidebarHidden),
  imageWatermark: { enabled: watermarkLocked(tier) ? true : row?.imageWatermark === true, locked: watermarkLocked(tier) },
  // Off unless this account turned it on; a missing row or value is off.
  matureContent: { enabled: row?.matureContent === true },
  // On unless this account turned it off: a missing row or value is on, as images already used the conversation.
  imageContext: { enabled: row?.imageContext !== false },
  // The VibhavGPT Buddy: always a whole, valid record; the default (on) until this account changes it. A refused saved name is withheld.
  buddy: shownBuddy(row?.buddy).buddy,
  buddyNameWithheld: shownBuddy(row?.buddy).withheld,
  // The buddy's personalization (frontend/src/buddy/buddy-profile.js): off and empty until this account sets it up.
  buddyProfile: normalizeBuddyProfile(row?.buddyProfile),
});

// A new buddy name, checked the way every display name is (src/security/display-name.js): the word list read past capitals, accents,
// look-alike letters from other scripts, digits and symbols for letters and spaced-out spelling, with whole-word matching for short words
// so ordinary names that merely contain the same letters are never refused; then, where configured, a second opinion that can only add
// a refusal. The name is checked as typed and as it will be stored (brackets and quotes removed), so neither reading slips through.
async function buddyNameAllowed(raw, cleaned, reviewName) {
  if (cleaned === BUDDY_DEFAULT_NAME) return true;
  if (buddyNameIssue(raw)) return false;
  if (!checkDisplayName(String(raw).normalize("NFKC")).allowed || !checkDisplayName(cleaned).allowed) return false;
  return (await reviewName(cleaned)).allowed !== false;
}

// The buddy after a change, computed by PostgreSQL from the row as it is at the moment of the write (the conflicting row is locked for the
// update): the saved record, or the default when there is none or it is not an object, then the validated change on top, then the
// current version. Only the named fields change, however many saves arrive together. A read still normalizes, as for any stored record.
function mergeBuddySql(change) {
  const fallback = JSON.stringify(DEFAULT_BUDDY);
  return sql`(CASE WHEN jsonb_typeof("account_preferences"."buddy") = 'object' THEN "account_preferences"."buddy" ELSE ${fallback}::jsonb END || ${JSON.stringify(change)}::jsonb || ${JSON.stringify({ v: BUDDY_VERSION })}::jsonb)`;
}

// The same for the profile: only the named fields change, in the database, at the moment of the write.
function mergeProfileSql(change) {
  const fallback = JSON.stringify(EMPTY_BUDDY_PROFILE);
  return sql`(CASE WHEN jsonb_typeof("account_preferences"."buddy_profile") = 'object' THEN "account_preferences"."buddy_profile" ELSE ${fallback}::jsonb END || ${JSON.stringify(change)}::jsonb || ${JSON.stringify({ v: BUDDY_PROFILE_VERSION })}::jsonb)`;
}

export const MATURE_CONTENT_INELIGIBLE = "Mature content can be turned on only after you confirm your age and accept the Terms of Service and Privacy Policy.";

export function createPreferencesRouter({ database = db, session = requireSession, tierOf = async (userId) => (await getCurrentUsage(userId)).tier, reviewName = reviewDisplayName, eligibility = async (userId) => agreementStatus(await loadAgreements(userId, database)) } = {}) {
  const tierFor = (userId) => Promise.resolve().then(() => tierOf(userId)).catch(() => "free");
  const router = Router();
  router.use(session);
  // Room for the profile's lists and notes in any script (a Telugu or Hindi character takes three bytes).
  router.use(express.json({ limit: "8kb" }));

  router.get("/", async (req, res, next) => {
    try {
      const userId = req.authSession.user.id;
      const [row, tier] = await Promise.all([loadPreferences(userId, database), tierFor(userId)]);
      return noStore(res).status(200).json({ preferences: preferencesResponse(row, tier) });
    } catch (error) {
      return next(error);
    }
  });

  router.patch("/", async (req, res, next) => {
    try {
      const userId = req.authSession.user.id;
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const changes = {};
      if ("accent" in body) {
        if (body.accent !== null && !ACCENT_IDS.includes(body.accent)) return noStore(res).status(400).json({ error: "That accent is not available.", code: "bad_accent" });
        changes.accent = body.accent;
      }
      if ("sidebarHidden" in body) {
        if (!Array.isArray(body.sidebarHidden) || body.sidebarHidden.some((id) => !SIDEBAR_ITEM_IDS.includes(id))) return noStore(res).status(400).json({ error: "That sidebar item is not available.", code: "bad_sidebar_item" });
        changes.sidebarHidden = sidebarHidden(body.sidebarHidden);
      }
      if ("imageContext" in body) {
        if (typeof body.imageContext !== "boolean") return noStore(res).status(400).json({ error: "Send true or false.", code: "bad_image_context" });
        changes.imageContext = body.imageContext;
      }
      if ("matureContent" in body) {
        if (typeof body.matureContent !== "boolean") return noStore(res).status(400).json({ error: "Send true or false.", code: "bad_mature_content" });
        // Turning it on is checked on the server against the account's agreements record (Batch 6): the age check passed and the current
        // Terms of Service and Privacy Policy accepted (an older version accepted is not enough). An account that is blocked, has not
        // confirmed its age, or has not accepted the current versions cannot turn it on, whatever the client sends; if the record cannot
        // be read, it is refused. Turning it off is always allowed.
        if (body.matureContent === true) {
          const status = await eligibility(userId).catch(() => null);
          if (!status || status.blocked || !status.ageChecked || !status.accepted || status.required) return noStore(res).status(403).json({ error: MATURE_CONTENT_INELIGIBLE, code: "mature_content_ineligible" });
        }
        changes.matureContent = body.matureContent;
      }
      let buddyChange = null;
      if ("buddy" in body) {
        // A change may name any of enabled, name, shape and colour; the rest stay as saved. The merge happens in the database, in the same
        // statement as the write (below), so two saves at once (Hide in one tab, a new colour in another) never undo each other's fields.
        const checked = validateBuddyChange(body.buddy);
        if (!checked.ok) return noStore(res).status(400).json({ error: checked.error, code: checked.code });
        buddyChange = checked.change;
        // A refused name refuses the whole save, so nothing is half-applied; the editor keeps the other changes to send again.
        if ("name" in buddyChange && !(await buddyNameAllowed(body.buddy.name, buddyChange.name, reviewName))) {
          return noStore(res).status(400).json({ error: BUDDY_NAME_NOT_ALLOWED, code: "buddy_name_not_allowed" });
        }
      }
      // The buddy's personalization: a change to some of its fields, or null to delete all of it.
      let profileChange = null;
      let profileReset = false;
      if ("buddyProfile" in body) {
        const checked = validateBuddyProfileChange(body.buddyProfile);
        if (!checked.ok) return noStore(res).status(400).json({ error: checked.error, code: checked.code });
        if (checked.reset) profileReset = true;
        else profileChange = checked.change;
      }
      const tier = await tierFor(userId);
      if ("imageWatermark" in body) {
        if (typeof body.imageWatermark !== "boolean") return noStore(res).status(400).json({ error: "Send true or false.", code: "bad_watermark" });
        if (watermarkLocked(tier)) {
          if (body.imageWatermark === false) return noStore(res).status(403).json({ error: "Images on the Free plan always carry the VibhavOS mark.", code: "watermark_required" });
        } else {
          changes.imageWatermark = body.imageWatermark;
        }
      }
      if (!Object.keys(changes).length && !buddyChange && !profileChange && !profileReset) {
        if ("imageWatermark" in body) return noStore(res).status(200).json({ preferences: preferencesResponse(await loadPreferences(userId, database), tier) });
        return noStore(res).status(400).json({ error: "Nothing to change.", code: "empty" });
      }
      const [row] = await database
        .insert(accountPreferences)
        .values({
          userId,
          ...changes,
          ...(buddyChange ? { buddy: normalizeBuddy({ ...DEFAULT_BUDDY, ...buddyChange }) } : {}),
          ...(profileReset ? { buddyProfile: null } : profileChange ? { buddyProfile: normalizeBuddyProfile({ ...EMPTY_BUDDY_PROFILE, ...profileChange }) } : {}),
        })
        .onConflictDoUpdate({
          target: accountPreferences.userId,
          set: {
            ...changes,
            ...(buddyChange ? { buddy: mergeBuddySql(buddyChange) } : {}),
            ...(profileReset ? { buddyProfile: null } : profileChange ? { buddyProfile: mergeProfileSql(profileChange) } : {}),
            updatedAt: new Date(),
          },
        })
        .returning();
      return noStore(res).status(200).json({ preferences: preferencesResponse(row, tier) });
    } catch (error) {
      return next(error);
    }
  });

  // A body that is not valid JSON, or too large, is the sender's mistake, not a server fault.
  router.use((error, _req, res, next) => {
    if (error?.type === "entity.parse.failed" || error?.type === "entity.too.large") return noStore(res).status(400).json({ error: "Send a small JSON object.", code: "bad_request" });
    return next(error);
  });

  return router;
}
