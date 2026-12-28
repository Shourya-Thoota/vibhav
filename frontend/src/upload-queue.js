// Attachments for one message (Batch 3B, #34): up to 10, chosen in any mix of supported images and documents, each uploaded as soon
// as it is added, with its own progress, cancel and retry. The server enforces the same rules (src/uploads/service.js): this file only
// says them early and plainly.
import { API_BASE, apiPath, responseError } from "./api.js";
import { isImageUpload, perFileProblem } from "./upload-guidance.js";

export const MAX_ATTACHMENTS = 10;
const MB = 1024 * 1024;
const SUPPORTED = new Set([".pdf", ".docx", ".txt", ".md", ".csv", ".json", ".jpg", ".jpeg", ".png", ".webp", ".gif"]);
export const SUPPORTED_LABEL = "PDF, Word (.docx), text, Markdown, CSV, JSON, JPEG, PNG, WebP or GIF";
export const ATTACHMENT_ACCEPT = ".pdf,.docx,.txt,.md,.csv,.json,.jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif";

const extensionOf = (name) => {
  const lower = String(name ?? "").toLowerCase();
  const dot = lower.lastIndexOf(".");
  return dot >= 0 ? lower.slice(dot) : "";
};

/**
 * Which of the newly chosen files can join the ones already attached. Files are taken in order until the message holds 10; each one
 * that is left out is named with its reason, so nothing is dropped silently.
 * @returns {{ accepted: File[], rejected: { name: string, reason: string }[] }}
 */
export function planAttachmentAdd(existing, incoming, limits) {
  const accepted = [];
  const rejected = [];
  let count = existing.length;
  let total = existing.reduce((sum, item) => sum + (Number(item.file?.size ?? item.size) || 0), 0);
  for (const file of incoming) {
    const name = file?.name || "File";
    if (!SUPPORTED.has(extensionOf(name))) {
      rejected.push({ name, reason: `isn't a supported type (${SUPPORTED_LABEL})` });
      continue;
    }
    if (!(Number(file.size) > 0)) {
      rejected.push({ name, reason: "is empty" });
      continue;
    }
    if (count >= MAX_ATTACHMENTS) {
      rejected.push({ name, reason: `wasn't added: a message can carry up to ${MAX_ATTACHMENTS} files` });
      continue;
    }
    const tooLarge = limits ? perFileProblem(limits, [file]) : null;
    if (tooLarge) {
      rejected.push({ name, reason: tooLarge.replace(`${name} is `, "is ") });
      continue;
    }
    if (limits && total + file.size > Number(limits.messageBytes)) {
      rejected.push({ name, reason: `would take this message over ${Math.round(Number(limits.messageBytes) / MB)} MB, the limit for one message on your plan` });
      continue;
    }
    accepted.push(file);
    count += 1;
    total += file.size;
  }
  return { accepted, rejected };
}

/** One sentence for the files that were left out, or "". */
export function rejectionMessage(rejected) {
  if (!rejected.length) return "";
  if (rejected.length === 1) return `${rejected[0].name} ${rejected[0].reason}.`;
  const shown = rejected.slice(0, 3).map((item) => `${item.name} ${item.reason}`).join("; ");
  return `${rejected.length} files weren't added: ${shown}${rejected.length > 3 ? `; and ${rejected.length - 3} more` : ""}.`;
}

/** True while any attachment is still uploading; a message waits for them. */
export const anyUploading = (items) => items.some((item) => item.status === "uploading");
/** The ids of uploaded attachments, in the order they were added. */
export const readyIds = (items) => items.filter((item) => item.status === "ready" && item.id).map((item) => item.id);
export const isImageAttachment = (item) => isImageUpload(item.file) || String(item.file?.type ?? "").startsWith("image/");

/**
 * Uploads one file to POST /api/uploads with real progress (bytes sent, as the browser reports them; never estimated).
 * Resolves with the server's attachment record. Rejects with an AbortError when cancelled, or with the server's own error.
 */
export function uploadAttachment(file, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Upload cancelled", "AbortError"));
      return;
    }
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort, { once: true });
    xhr.open("POST", `${API_BASE}${apiPath("/api/uploads")}`);
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(Math.min(1, event.loaded / event.total));
    };
    xhr.onload = () => {
      signal?.removeEventListener("abort", abort);
      const data = xhr.response && typeof xhr.response === "object" ? xhr.response : null;
      if (xhr.status >= 200 && xhr.status < 300 && data?.attachments?.[0]) {
        resolve(data.attachments[0]);
        return;
      }
      reject(responseError(data ?? {}, xhr.status));
    };
    xhr.onerror = () => {
      signal?.removeEventListener("abort", abort);
      reject(responseError({ code: "network-error", error: "The upload was interrupted. Check your connection and try again." }));
    };
    xhr.onabort = () => {
      signal?.removeEventListener("abort", abort);
      reject(new DOMException("Upload cancelled", "AbortError"));
    };
    const body = new FormData();
    body.append("files", file);
    xhr.send(body);
  });
}
