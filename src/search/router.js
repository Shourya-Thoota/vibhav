import { calendar, failureText, researchSession, searchIssue } from "./research.js";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { requireSession } from "../middleware/require-session.js";
import { searchWeb } from "./service.js";

// Web search calls a paid provider. The limit is per signed-in account.
export const WEB_SEARCH_RATE_LIMIT = Object.freeze({ windowMs: 60 * 1000, limit: 30 });

export const webSearchLimiter = rateLimit({
  windowMs: WEB_SEARCH_RATE_LIMIT.windowMs,
  limit: WEB_SEARCH_RATE_LIMIT.limit,
  keyGenerator: (req) => `web-search:${req.authSession.user.id}`,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "You are searching very quickly. Please wait a moment.", code: "rate_limited" },
});

export const searchRouter = Router();
searchRouter.post("/", requireSession, webSearchLimiter, async (req, res) => {
  const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
  if (!query) return res.status(400).json({error:"A search query is required."});
  try {
    const retrieve = researchSession(searchWeb,{clock:calendar(new Date())});
    res.set("Cache-Control","no-store");
    return res.json(await retrieve(query,{userId:req.authSession.user.id,web:true}));
  } catch (error) {
    const code = searchIssue(error);
    return res.status(code==="private" ? 400 : code==="limited" ? 429 : 503).json({error:failureText(code),code});
  }
});
