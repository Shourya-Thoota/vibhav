// Stage an unpacked development directory. No signing, packaging or publication.
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The browsers that offer Auto-Browse, where the panel may talk to VibhavGPT and may ask for access to a site during a run.
const SITE_ACCESS = ["https://*/*", "http://*/*"];

const ICONS = { 16: "icons/icon-16.png", 32: "icons/icon-32.png", 48: "icons/icon-48.png", 128: "icons/icon-128.png" };
// Chrome and Edge get the full app. Firefox gets the smaller panel that prepares a question to paste into the website.
const APP_FILES = ["app.html", "app.css", "app.js", "theme.js", "chat-api.js", "page-tools.js", "markdown.js", "open.js", "auto-browse.js", "agent-policy.js", "agent-page.js", "agent-config.js", "models.js"];
const FIREFOX_FILES = ["panel.html", "panel.css", "panel.js", "open.js"];
// The website's own typeface.
const SITE_FILES = {
  "fonts/inter-latin-wght-normal.woff2": "public/fonts/v1/inter/inter-latin-wght-normal.woff2",
  "fonts/inter-latin-ext-wght-normal.woff2": "public/fonts/v1/inter/inter-latin-ext-wght-normal.woff2",
  "fonts/OFL.txt": "public/fonts/v1/inter/OFL.txt",
};

export async function prepare(browser, target, { apiOrigin = "https://api.vibhavgpt.com", siteOrigin = "https://vibhavgpt.com" } = {}) {
  if (!["chrome", "edge", "firefox"].includes(browser) || !target) {
    throw new Error("Usage: node browser-extension/prepare.mjs chrome|edge|firefox NEW_DIRECTORY");
  }
  const firefox = browser === "firefox";
  for (const [name, value] of Object.entries({ apiOrigin, siteOrigin })) {
    const url = new URL(value);
    if (url.origin !== value || !(url.protocol === "https:" || url.hostname === "127.0.0.1")) throw new Error(`${name} must be an https origin.`);
  }
  const manifest = {
    manifest_version: 3,
    name: "VibhavGPT",
    version: "0.4.0",
    description: firefox ? "Review selected text and prepare a question for VibhavGPT."
      : "Chat with VibhavGPT beside any page, or have it browse the page with your approval.",
    icons: ICONS,
    action: { default_title: "Open VibhavGPT", default_icon: ICONS },
    // "storage" keeps the chosen approval mode. The browser shows no warning for it.
    permissions: ["activeTab", "scripting", ...(firefox ? [] : ["sidePanel", "storage"])],
    content_security_policy: { extension_pages: `default-src 'self'; object-src 'none'; connect-src ${firefox ? "'none'" : apiOrigin}; img-src 'self' blob:; base-uri 'none'; form-action 'none'` },
    // Never granted at install. Asked for one site at a time, from a click in the panel, and given back when a run ends.
    ...(firefox ? {} : { optional_host_permissions: SITE_ACCESS }),
    ...(firefox ? {
      sidebar_action: { default_panel: "panel.html", default_title: "VibhavGPT", default_icon: ICONS, open_at_install: false },
      background: { scripts: ["open.js"] },
    } : {
      side_panel: { default_path: "app.html" },
      background: { service_worker: "open.js" },
    }),
  };
  await mkdir(target);
  await mkdir(join(target, "icons"));
  for (const file of [...(firefox ? FIREFOX_FILES : APP_FILES), ...Object.values(ICONS)]) {
    await copyFile(new URL("./shared/" + file, import.meta.url), join(target, file));
  }
  if (!firefox) {
    await mkdir(join(target, "fonts"));
    for (const [file, source] of Object.entries(SITE_FILES)) await copyFile(new URL("../frontend/" + source, import.meta.url), join(target, file));
    await writeFile(join(target, "agent-config.js"), `// Written by prepare.mjs.\nexport const API_ORIGIN = ${JSON.stringify(apiOrigin)};\nexport const SITE_ORIGIN = ${JSON.stringify(siteOrigin)};\n`);
  }
  await writeFile(join(target, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await prepare(process.argv[2], process.argv[3]);
}
