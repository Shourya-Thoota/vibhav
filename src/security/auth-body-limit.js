// Bodies sent to the sign-in library are small JSON objects. Anything over AUTH_BODY_LIMIT is refused before the library reads it
// (Batch 6 security audit): the library's request validation can be made to use a great deal of memory by an oversized body (a
// dependency advisory, until the library is upgraded), and no sign-in, code or passkey request comes near this size.
//
// The limit is on the bytes actually received, not only on the declared Content-Length, so a chunked (streamed) body without a length,
// or one that sends more than it declared, is cut off at the limit as well. The body is read here, once, and handed on unchanged:
//
//   - The sign-in library's Node adapter reads the request stream itself; once the stream has been read, it takes `req.body` instead, and
//     passes a string through exactly as it is. So the library receives the same text it would have read, and decides what it means
//     (JSON or form) exactly as before. A request it would have treated as having no body (no Content-Type, or an empty body) is left
//     without one here too.
//   - The few routes of ours that read JSON from an auth path use authJson (below) in place of express.json(), which parses the text read
//     here with express.json()'s rules (objects and arrays only; a malformed body is the same 400 parse error).

import express from "express";

export const AUTH_BODY_LIMIT = 64 * 1024;
const plainJson = express.json({ limit: AUTH_BODY_LIMIT });

const tooLarge = (res, req) => {
  // Stop reading at once and close the connection after answering, so a sender that keeps streaming gets no further.
  res.set("Connection", "close");
  res.on("finish", () => req.destroy());
  return res.status(413).json({ error: "That request is too large.", code: "auth_body_too_large" });
};

export function capAuthBody(req, res, next) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const declared = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > AUTH_BODY_LIMIT) {
    req.resume?.();
    return tooLarge(res, req);
  }
  // The library ignores the body of a request with no Content-Type; it is not read here either.
  if (!req.headers?.["content-type"] || req.readableEnded || typeof req.on !== "function") return next();

  const chunks = [];
  let total = 0;
  let done = false;
  const finish = (error) => {
    if (done) return;
    done = true;
    req.off("data", onData);
    req.off("end", onEnd);
    req.off("error", onError);
    if (error) return next(error);
    if (total > 0) req.body = Buffer.concat(chunks, total).toString("utf8");
    // Tells express.json() (and other body-parser middleware) the body has been read, so nothing waits on the finished stream.
    req._body = true;
    req.authBodyRead = true;
    return next();
  };
  function onData(chunk) {
    total += chunk.length;
    if (total > AUTH_BODY_LIMIT) {
      done = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.pause();
      tooLarge(res, req);
      return;
    }
    chunks.push(chunk);
  }
  function onEnd() { finish(); }
  function onError(error) { finish(error); }
  req.on("data", onData);
  req.on("end", onEnd);
  req.on("error", onError);
  return undefined;
}

const isJson = (req) => /^application\/(?:[a-z0-9.+-]*\+)?json\b/i.test(String(req.headers?.["content-type"] ?? ""));

function parseFailure(message) {
  return Object.assign(new SyntaxError(message), { status: 400, statusCode: 400, expose: true, type: "entity.parse.failed" });
}

/**
 * express.json() for routes under the auth paths: the body capAuthBody read, parsed with express.json()'s defaults (strict: an object or
 * an array; anything else, or malformed JSON, is a 400 parse error). A body of another type, or none, leaves req.body unset, as
 * express.json() does.
 */
export function authJson(req, _res, next) {
  // Mounted where capAuthBody did not run (a router on its own, in a test): express.json() itself, so behaviour is unchanged.
  if (!req.authBodyRead) return plainJson(req, _res, next);
  if (typeof req.body !== "string") { req.body = undefined; return next(); }
  if (!isJson(req)) { req.body = undefined; return next(); }
  const text = req.body.trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return next(parseFailure("Unexpected token in JSON body"));
  try {
    req.body = JSON.parse(req.body);
    return next();
  } catch (error) {
    return next(parseFailure(error.message));
  }
}
