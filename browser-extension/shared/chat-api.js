// The panel's calls to VibhavGPT: the same chat, history, plan and upload routes the website uses, with the website's sign-in. The
// browser allows them only once the person has given the extension access to VibhavGPT's API address.
import { API_ORIGIN } from "./agent-config.js";
import { siteAccess } from "./agent-policy.js";

const api = globalThis.browser ?? globalThis.chrome;
const origins = siteAccess(API_ORIGIN);

export const hasAccess = async () => Boolean(await api?.permissions?.contains({ origins }).catch(() => false));
// Call straight from a click or key press: the browser only asks the person then.
export const requestAccess = () => api.permissions.request({ origins });

export class ApiError extends Error {
  constructor(message, { status = 0, code = "" } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SIGN_IN = "Please sign in at vibhavgpt.com in this browser first, then try again.";

function failure(data, status) {
  const message = status === 401 ? SIGN_IN : data?.access?.message ?? data?.error ?? `VibhavGPT couldn’t do that (error ${status}).`;
  return new ApiError(String(message), { status, code: String(data?.code ?? "") });
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API_ORIGIN}${path}`, { ...options, credentials: "include" });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError("Couldn’t reach VibhavGPT. Check your connection and try again.");
  }
  if (!response.ok) throw failure(await response.json().catch(() => null), response.status);
  return response;
}

async function json(path, options) {
  const response = await request(path, options);
  try {
    return await response.json();
  } catch {
    throw new ApiError("VibhavGPT returned an unreadable answer. Try again.");
  }
}

export async function getAccount() {
  // The plan decides what the panel offers, so it is needed. The name is only shown, so chat does not depend on it.
  const [me, usage] = await Promise.all([json("/api/me").catch(() => null), json("/api/usage")]);
  return { name: me?.user?.name ?? "", email: me?.user?.email ?? "", tier: usage?.tier ?? "free" };
}

export const listConversations = async () => (await json("/api/chat/conversations")).conversations ?? [];
export const getConversation = (id) => json(`/api/chat/conversations/${encodeURIComponent(id)}`);

export async function uploadImage(blob, name, signal) {
  const form = new FormData();
  form.append("files", blob, name);
  const body = await json("/api/uploads", { method: "POST", body: form, signal });
  return body.attachments[0].id;
}

/** Sends one message and follows the reply. `onEvent(name, data)` sees each event; resolves with the finished reply. */
export async function streamReply(payload, { signal, onEvent }) {
  const response = await request("/api/chat/stream", {
    method: "POST",
    // X-Turn-Key: one per send, so the same send arriving twice is answered once. No X-Reply-Detach: closing the panel stops the reply.
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", "X-Turn-Key": crypto.randomUUID() },
    body: JSON.stringify(payload),
    signal,
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let complete = null;
  const handle = (block) => {
    const event = /^event:\s*(.+)$/m.exec(block)?.[1]?.trim();
    const encoded = /^data:\s*(.+)$/m.exec(block)?.[1];
    if (!event || !encoded) return;
    let data;
    try { data = JSON.parse(encoded); } catch { throw new ApiError("VibhavGPT returned an unreadable answer. Try again."); }
    if (event === "error") throw failure(data, data.status ?? 500);
    if (event === "complete") complete = data;
    onEvent(event, data);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop();
      blocks.forEach(handle);
      if (done) break;
    }
  } catch (error) {
    if (signal?.aborted || error instanceof ApiError) throw error;
    throw new ApiError("The connection ended before VibhavGPT finished replying.");
  }
  if (buffer.trim()) handle(buffer);
  if (!complete) throw new ApiError("The reply ended early. Try again.");
  return complete;
}
