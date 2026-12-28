// What a connector failure may put in the logs (2026-11-28). A provider's error text can quote the request it refused: an email address, a
// message, a file name, a snippet of a document. None of that is logged. What is logged says what kind of failure it was, which is enough to
// find it (with the provider's own log id) without carrying anyone's data.

// Reason tokens providers send that name a cause and nothing else (Google's error reasons and similar).
const SAFE_REASON = /^[A-Za-z][A-Za-z0-9_]{1,63}$/;

/** A summary of an error that holds no message text: its type, code, HTTP status, a reason token, the provider log id and the text's length. */
export function safeErrorSummary(error) {
  const message = typeof error === "string" ? error : String(error?.message ?? "");
  const reason = typeof error?.reason === "string" && SAFE_REASON.test(error.reason) ? error.reason : null;
  const code = typeof error?.code === "string" || typeof error?.code === "number" ? String(error.code).slice(0, 64) : null;
  const status = Number(error?.httpStatus ?? error?.status);
  return {
    errorType: typeof error === "object" && error ? String(error.name || "Error").slice(0, 40) : "Error",
    code,
    httpStatus: Number.isInteger(status) && status > 0 ? status : null,
    reason,
    logId: typeof error?.logId === "string" ? error.logId.slice(0, 80) : null,
    messageLength: message.length,
  };
}
