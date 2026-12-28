const api = globalThis.browser ?? globalThis.chrome;
const draft = document.querySelector("#draft");
const read = document.querySelector("#read");
const titleButton = document.querySelector("#title");
const copy = document.querySelector("#copy");
const statusLine = document.querySelector("#status");
let revision = 0;

// Runs only in the top frame of the tab chosen by the user. Never include
// the page URL, surrounding HTML, form fields or editable documents.
function selectedText() {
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
  return text.length > 8000 ? null : text;
}

const review = document.querySelector("#review");
const quotes = document.querySelector("#quotes");
const append = document.querySelector("#append");
const cancel = document.querySelector("#cancel");

function updateReview() {
  review.hidden = !quotes.childElementCount && !read.disabled;
  append.disabled = read.disabled || !quotes.querySelector("input:checked");
}

function discardSelections() {
  revision++;
  quotes.replaceChildren();
  review.hidden = true;
  read.disabled = titleButton.disabled = false;
}

function stageSelection(host, text) {
  const item = document.createElement("li");
  const source = document.createElement("bdi");
  source.textContent = host;
  const quote = document.createElement("blockquote");
  quote.textContent = text;
  quote.dir = "auto";
  quote.tabIndex = 0;
  const label = document.createElement("label");
  const include = document.createElement("input");
  include.type = "checkbox";
  include.checked = true;
  include.onchange = () => {
    updateReview();
    statusLine.textContent = include.checked ? "Quote included." : "Quote excluded from the draft.";
  };
  label.append(include, "Include quote from ", source);
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove quote";
  remove.onclick = () => {
    item.remove();
    updateReview();
    statusLine.textContent = "Quote removed.";
    read.focus();
  };
  item.append(label, quote, remove);
  quotes.append(item);
  review.hidden = false;
  statusLine.textContent = "Selection ready. Add another from a different tab or review the quotes.";
  quote.focus();
}

cancel.onclick = () => {
  discardSelections();
  statusLine.textContent = "Selections discarded. Your draft is unchanged.";
  read.focus();
};

append.onclick = () => {
  const approved = Array.from(quotes.querySelectorAll("input:checked"), input =>
    input.closest("li").querySelector("blockquote").textContent.split(/\r\n?|\n/).map(line => "> " + line).join("\n"));
  if (!approved.length) return;
  draft.value = [draft.value, ...approved].filter(Boolean).join("\n\n");
  discardSelections();
  copy.disabled = false;
  statusLine.textContent = "Quotes added. Review the draft before copying.";
  draft.focus();
};

function reset() {
  discardSelections();
  draft.value = "";
  copy.disabled = true;
  read.disabled = titleButton.disabled = false;
  statusLine.textContent = "Draft cleared.";
}
document.querySelector("#clear").onclick = reset;
window.addEventListener("pagehide", reset);
draft.oninput = () => {
  revision++;
  read.disabled = titleButton.disabled = false;
  updateReview();
  copy.disabled = !draft.value.trim();
  statusLine.textContent = "Review before copying.";
};

read.onclick = () => capture(false);
titleButton.onclick = () => capture(true);

async function capture(titleOnly) {
  const request = ++revision;
  read.disabled = titleButton.disabled = true;
  review.hidden = false;
  append.disabled = true;
  statusLine.textContent = titleOnly ? "Reading title…" : "Reading selection…";
  const active = async () => (await api.tabs.query({ active: true, currentWindow: true }))[0];
  try {
    const tab = await active();
    if (request !== revision) return;
    if (!Number.isInteger(tab?.id) || tab.incognito || !/^https?:\/\//i.test(tab.url ?? "")) throw new Error();
    // Reading the title needs no injected script. Never substitute the URL for a missing title.
    const [frame] = titleOnly ? [{ result: tab.title?.trim() }] : await api.scripting.executeScript({ target: { tabId: tab.id }, func: selectedText });
    if (request !== revision) return;
    const current = await active();
    if (request !== revision) return;
    if (current?.id !== tab.id || current.incognito || current.url !== tab.url || !frame || frame.error) throw new Error();
    if (titleOnly && (!frame.result || tab.title !== current.title || frame.result.length > 8000 || /^https?:\/\//i.test(frame.result))) {
      statusLine.textContent = "No stable page title available. Select text on the page instead.";
    } else if (frame.result === null) {
      statusLine.textContent = "Select a shorter passage of up to 8,000 characters.";
    } else if (!frame.result) {
      statusLine.textContent = "Select text outside a form or editor, then try again.";
    } else {
      stageSelection(new URL(tab.url).hostname, frame.result);
    }
  } catch {
    if (request === revision) statusLine.textContent = "Use the toolbar icon on a regular web page, then try again.";
  } finally {
    if (request === revision) {
      read.disabled = titleButton.disabled = false;
      updateReview();
    }
  }
}

copy.onclick = async () => {
  const request = revision;
  try {
    await navigator.clipboard.writeText(draft.value);
    if (request === revision) statusLine.textContent = "Copied. Paste your draft into chat.";
  } catch {
    if (request !== revision) return;
    draft.focus();
    draft.select();
    statusLine.textContent = "Copy the selected draft with your keyboard.";
  }
};

// Only a file explicitly picked by the user can enter this preview. Copy
// rendered pixels so the original file name and embedded metadata stay local.
const file = document.querySelector("#file");
const preview = document.querySelector("#preview");
const copyImage = document.querySelector("#copy-image");
const removeImage = document.querySelector("#remove-image");
const imageStatus = document.querySelector("#image-status");
let imageRevision = 0;
let png = null;

function clearImage() {
  imageRevision++;
  file.value = "";
  preview.width = preview.height = 0;
  preview.hidden = copyImage.hidden = removeImage.hidden = true;
  png = null;
  imageStatus.textContent = "";
}
document.querySelector("#clear").addEventListener("click", clearImage);
window.addEventListener("pagehide", clearImage);
removeImage.onclick = () => {
  clearImage();
  file.focus();
  imageStatus.textContent = "Screenshot removed.";
};

file.onchange = async () => {
  const selected = file.files[0];
  if (!selected) return;
  clearImage();
  const request = imageRevision;
  if (!["image/png", "image/jpeg"].includes(selected.type) || selected.size > 8 * 1024 * 1024) {
    imageStatus.textContent = "Choose a PNG or JPEG no larger than 8 MB.";
    return;
  }
  removeImage.hidden = false;
  imageStatus.textContent = "Preparing preview…";
  let bitmap;
  try {
    const header = new Uint8Array(await selected.slice(0, 8).arrayBuffer());
    const signature = selected.type === "image/png" ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
    if (!signature.every((byte, i) => header[i] === byte)) throw new Error();
    if (request !== imageRevision) return;
    bitmap = await createImageBitmap(selected);
    if (request !== imageRevision) return;
    if (bitmap.width * bitmap.height > 16_000_000 || Math.max(bitmap.width, bitmap.height) > 8192) {
      clearImage();
      imageStatus.textContent = "Choose a smaller screenshot, up to 16 megapixels and 8,192 pixels per side.";
      return;
    }
    preview.width = bitmap.width;
    preview.height = bitmap.height;
    preview.getContext("2d").drawImage(bitmap, 0, 0);
    const encoded = await new Promise(resolve => preview.toBlob(resolve, "image/png"));
    if (request !== imageRevision) return;
    if (!encoded) throw new Error();
    png = encoded;
    preview.hidden = copyImage.hidden = false;
    imageStatus.textContent = "Review this image before copying.";
  } catch {
    if (request !== imageRevision) return;
    clearImage();
    imageStatus.textContent = "Could not read that screenshot. Choose another PNG or JPEG.";
  } finally {
    bitmap?.close();
  }
};

copyImage.onclick = async () => {
  if (!png) return;
  const request = imageRevision;
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    if (request === imageRevision) imageStatus.textContent = "Screenshot copied. Paste it into chat before copying the draft.";
  } catch {
    if (request === imageRevision) imageStatus.textContent = "Image copying is unavailable. Attach the file directly in chat.";
  }
};
