// Only server-controlled fields enter model context. Never send provider text,
// recipient addresses, account references, message bodies or resource URLs.
export function executionState(action, now = Date.now()) {
  switch (action.status) {
    case "pending": return new Date(action.expiresAt).getTime() <= now ? "expired" : "pending_approval";
    case "in_progress":
      if (action.result?.dispatchStatus === "provider_succeeded") break;
      return action.result?.dispatchStatus === "dispatch_started" ? "executing" : "approved";
    case "completed":
      if (action.result?.dispatchStatus === "user_reported_uploaded") return "user_reported";
      break;
    case "failed": case "expired": case "discarded": return action.status;
    default: return "unknown";
  }
  return action.toolName === "outlook_send_mail" || action.result?.executionState === "provider_accepted" ? "provider_accepted" : "completed";
}

export function receiptContext(actions) {
  const facts = actions.filter(a => /^[a-z0-9_]{1,80}$/.test(a.toolName) && /^[a-f0-9-]{36}$/i.test(a.id))
    .map(a => ({ id: a.id, tool: a.toolName, state: executionState(a), executed: a.executedAt ? new Date(a.executedAt).toISOString() : null }));
  return facts.length ? "\nServer action records, newest request first. These supersede earlier approval requests. Approval is not execution. Provider acceptance does not prove delivery or a Sent Items match. A failed lookup does not undo a successful action. Never repeat a write to verify it.\n" + JSON.stringify(facts) : "";
}

export function sendStatus(question, actions) {
  if (!/^(?:was (?:it|that|the (?:email|message)) sent|did you send (?:it|that|the (?:email|message))|has it been sent)[?.! ]*$/i.test(question.trim())) return null;
  const last = actions[0];
  if (!last || !["outlook_send_mail", "gmail_send_email"].includes(last.toolName)) return null;
  return ({
    pending_approval: "The latest email is waiting for your approval.",
    approved: "You approved the email. Sending hasn’t been confirmed yet.",
    executing: "The send request is in progress. I don’t have confirmation yet.",
    provider_accepted: (last.toolName === "outlook_send_mail" ? "Outlook" : "Gmail") + " accepted the email for sending. I haven’t verified Sent Items or recipient delivery.",
    completed: "Gmail confirmed the email was sent. Recipient delivery hasn’t been verified.",
    expired: "The latest approval expired before sending.",
    discarded: "The latest email was discarded before sending.",
    failed: "The latest send request failed. I haven’t retried it.",
    unknown: "I can’t confirm whether the latest email was sent. Check Sent Items before sending again.",
  })[executionState(last)];
}

export function outlookScopeAllows(scopes, write) {
  // Some managed grants do not expose scopes. Provider authorization remains mandatory.
  if (!Array.isArray(scopes) || !scopes.length) return true;
  const names = scopes.map(s => String(s).split("/").at(-1).toLowerCase());
  return write ? names.includes("mail.send") : names.some(s => ["mail.read", "mail.readwrite"].includes(s));
}

// Successful provider payloads can contain the entire email or document. Keep
// identifiers needed for reconciliation and only trusted Drive resource links.
export function resultMetadata(data) {
  const result = {};
  const source = { ...data, sha: data?.sha ?? data?.commit?.sha };
  for (const key of ["requestId","presentationId","ts","id","documentId","messageId","threadId","eventId","fileId","pageId","sha","number","status","statusCode"]) {
    const value = source[key];
    if (Number.isSafeInteger(value) || (typeof value === "string" && /^[a-zA-Z0-9_:/+=.@-]{1,512}$/.test(value))) result[key] = value;
  }
  for (const key of ["webViewLink","documentUrl","url"]) {
    try {
      const url = new URL(data?.[key]);
      if (url.protocol === "https:" && ["drive.google.com","docs.google.com"].includes(url.host) && !url.username && !url.password) {
        result[key] = url.origin + url.pathname;
      }
    } catch { /* missing or invalid resource link */ }
  }
  return result;
}

// A nonempty error page, echoed arguments or an empty search result is not
// confirmation of a mutation. Keep only the receipt, never the returned body.
export function writeEvidence(data) {
  if (!data || typeof data !== "object" || data.error || data.ok === false || data.success === false || data.successful === false) return false;
  const status = data.statusCode ?? data.status_code ?? data.status;
  if (status != null && (/^(?:error|failed|rejected|cancelled)$/i.test(status) || Number(status) >= 400)) return false;
  if (data.ok === true || /^(?:20[0-4]|accepted|queued|pending|ok|success|completed|created|updated|deleted)$/i.test(status)) return true;
  if (Array.isArray(data)) return data.length > 0 && data.every(writeEvidence);
  if (data.data && writeEvidence(data.data)) return true;
  const receipt = resultMetadata(data);
  return Object.keys(receipt).some(key => !["status","statusCode"].includes(key));
}
