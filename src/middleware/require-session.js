import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth.js";

// Better Auth probes its database before it notices that a request has no
// session. A request that presents neither the session cookie nor a bearer
// token has nothing to look up, so it stays anonymous. A presented credential
// is still resolved, and a failure to resolve it stays an error.
const SESSION_COOKIE = /^(?:__Host-|__Secure-)?better-auth\.session_token$/;

export function requestPresentsSessionCredential(req) {
  const authorization = req.headers?.authorization;
  if (typeof authorization === "string" && /^Bearer\s+\S+/i.test(authorization)) return true;
  const cookie = req.headers?.cookie;
  if (typeof cookie !== "string") return false;
  for (const part of cookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (SESSION_COOKIE.test(part.slice(0, separator).trim())) return true;
  }
  return false;
}

export async function loadOptionalSession(req, _res, next) {
  try {
    if (!requestPresentsSessionCredential(req)) return next();
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (session) {
      req.authSession = session;
      req.user = session.user;
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

export async function requireSession(req, res, next) {
  if (req.authSession) return next();
  return loadOptionalSession(req, res, (error) => {
    if (error) return next(error);
    if (!req.authSession) return res.status(401).json({ error: "Sign in is required." });
    return next();
  });
}
