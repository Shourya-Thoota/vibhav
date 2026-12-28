// What an approval card shows (2026-11-28): the exact target and the full content of what will run, as labelled rows, never a raw JSON dump
// and never cut short. A field that only the app uses (an account reference, a file's hash) is not shown; everything that reaches the service is.

// Internal fields: they bind the card to an account or a file, and mean nothing to the person reading it.
const INTERNAL_FIELDS = new Set(["accountRef", "sha256", "attachmentId", "folderId", "idempotencyKey"]);

const humanize = (key) => {
  const words = String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : String(key);
};

const row = (label, value) => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") return { label, value, kind: "text" };
  if (typeof value === "number" || typeof value === "boolean") return { label, value: String(value), kind: "text" };
  return { label, value: JSON.stringify(value, null, 2), kind: "code" };
};

// Tools whose fields read better with their own names and order. Anything not listed is shown field by field.
const LAYOUTS = Object.freeze({
  gmail_send_email: (p) => [row("From", p.senderLabel || "Your connected Gmail account"), row("To", p.to), row("Subject", p.subject), row("Message", p.body)],
  draft_email: (p) => [row("From", p.senderLabel || "Your connected Gmail account"), row("To", p.to), row("Subject", p.subject), row("Message", p.body)],
  outlook_send_mail: (p) => [row("From", p.senderLabel || "Your connected Outlook account"), row("To", p.to_email ?? p.to), row("Subject", p.subject), row("Message", p.body)],
  slack_post_message: (p) => [row("Channel", p.channel), row("Message", p.text ?? p.content)],
  google_drive_upload_file: (p) => [row("File", p.fileName), row("Folder", p.folderName || "My Drive"), row("Type", p.attachmentId ? p.mimeType : null), row("Content", p.content)],
});

/** The rows a card shows for this action: { label, value, kind: "text" | "code" }, every value in full. */
export function actionPreviewRows(action) {
  const payload = action?.payload && typeof action.payload === "object" ? action.payload : {};
  const layout = LAYOUTS[action?.toolName];
  if (layout) return layout(payload).filter(Boolean);
  return Object.entries(payload)
    .filter(([key]) => !INTERNAL_FIELDS.has(key))
    .map(([key, value]) => row(humanize(key), value))
    .filter(Boolean);
}

/** The approve button's words. */
export function approveLabel(action) {
  switch (action?.toolName) {
    case "gmail_send_email":
    case "outlook_send_mail":
      return "Approve & Send";
    case "draft_email":
      return "Approve & Save Draft";
    case "slack_post_message":
      return "Approve & Post";
    default:
      // A destructive card says what the button does: a delete deletes, a bulk change changes everything listed.
      if (action?.risk === "destructive") return /_delete_/.test(String(action?.toolName ?? "")) ? "Approve & Delete" : "Approve all changes";
      return "Approve & Execute";
  }
}

/** The body an approval sends: the hash of exactly the card shown, and for a destructive card its explicit confirmation. */
export function approvalRequestBody(action) {
  return JSON.stringify({ payloadHash: action?.payloadHash ?? null, ...(action?.risk === "destructive" ? { confirmDestructive: true } : {}) });
}
