// What the person can bring from a page into the chat: text they selected, the page title, a picture of the visible tab, or an image
// file they choose. Each is read only on their click, and shown in the composer before anything is sent.
const api = globalThis.browser ?? globalThis.chrome;

export const SELECTION_LIMIT = 4000;
const PAGE_HINT = "Click the VibhavGPT toolbar icon while a regular web page is showing, then try again.";

// Runs only in the top frame of the tab chosen by the user. Never include
// the page URL, surrounding HTML, form fields or editable documents.
export function selectedText(limit) {
  if (!["http:", "https:"].includes(location.protocol) || document.designMode === "on") return "";
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return "";
  const editable = "input,textarea,select,[contenteditable],[role=textbox]";
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const parent = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!parent || document.activeElement?.closest(editable) || parent.closest(editable)) return "";
  for (const field of parent.querySelectorAll(editable)) {
    if (range.intersectsNode(field)) return "";
  }
  const text = selection.toString().trim();
  return text.length > limit ? null : text;
}

const activeTab = async () => (await api.tabs.query({ active: true, currentWindow: true }))[0];
const readable = (tab) => Number.isInteger(tab?.id) && !tab.incognito && /^https?:\/\//i.test(tab.url ?? "");
// The tab must be the same page before and after reading it.
const unchanged = (before, after) => after?.id === before.id && !after.incognito && after.url === before.url;

/** The selected text on the active tab, or its title: { host, text }. Throws a sentence to show. */
export async function readFromPage({ title = false } = {}) {
  let tab, frame, current;
  try {
    tab = await activeTab();
    if (!readable(tab)) throw new Error();
    // Reading the title needs no injected script. Never substitute the URL for a missing title.
    [frame] = title ? [{ result: tab.title?.trim() }] : await api.scripting.executeScript({ target: { tabId: tab.id }, func: selectedText, args: [SELECTION_LIMIT] });
    current = await activeTab();
    if (!unchanged(tab, current) || !frame || frame.error) throw new Error();
  } catch {
    throw new Error(PAGE_HINT);
  }
  if (title && (!frame.result || tab.title !== current.title || frame.result.length > SELECTION_LIMIT || /^https?:\/\//i.test(frame.result))) {
    throw new Error("No stable page title available. Select text on the page instead.");
  }
  if (frame.result === null) throw new Error("Select a shorter passage of up to 4,000 characters.");
  if (!frame.result) throw new Error("Select text outside a form or editor, then try again.");
  return { host: new URL(tab.url).hostname, text: frame.result };
}

// Only rendered pixels are kept, so file names and embedded metadata stay on the device. Large pictures are scaled down.
async function repaint(source, longest = 2048) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(source);
    if (bitmap.width * bitmap.height > 16_000_000 || Math.max(bitmap.width, bitmap.height) > 8192) {
      throw new RangeError("Choose a smaller image, up to 16 megapixels and 8,192 pixels per side.");
    }
    const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error();
    return blob;
  } finally {
    bitmap?.close();
  }
}

/** A picture of what is visible on the active tab: { host, blob }. */
export async function captureTab() {
  try {
    const tab = await activeTab();
    if (!readable(tab)) throw new Error();
    const data = await api.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    if (!unchanged(tab, await activeTab())) throw new Error();
    const bytes = Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (character) => character.charCodeAt(0));
    return { host: new URL(tab.url).hostname, blob: await repaint(new Blob([bytes], { type: "image/png" })) };
  } catch {
    throw new Error(PAGE_HINT);
  }
}

/** An image the person chose from their device: { blob }. */
export async function readImageFile(file) {
  if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 8 * 1024 * 1024) throw new Error("Choose a PNG or JPEG no larger than 8 MB.");
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const signature = file.type === "image/png" ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
  if (!signature.every((byte, index) => header[index] === byte)) throw new Error("Could not read that image. Choose another PNG or JPEG.");
  try {
    return { blob: await repaint(file) };
  } catch (error) {
    throw error instanceof RangeError ? error : new Error("Could not read that image. Choose another PNG or JPEG.");
  }
}
