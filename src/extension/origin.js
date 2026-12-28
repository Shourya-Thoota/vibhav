// The browser-extension origins allowed to use Auto-Browse: BROWSER_EXTENSION_IDS, a comma-separated list of extension ids.
// While it is unset the whole route answers 404.
export function extensionOrigins(env = process.env) {
  return new Set(String(env.BROWSER_EXTENSION_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^[a-p]{32}$/.test(id))
    .map((id) => `chrome-extension://${id}`));
}
