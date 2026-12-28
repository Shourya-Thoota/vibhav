// The real Sidebar rendered to markup (react-dom/server), and render.menu() for the links of its account menu, for tests that check what it shows rather than its source text. Bundled once
// with esbuild (installed with the frontend) into a temporary CommonJS file, loaded, and the file removed.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function loadSidebar() {
  const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
  const esbuild = require("esbuild");
  const result = await esbuild.build({
    stdin: {
      contents: `import { renderToStaticMarkup } from "react-dom/server";
        import Sidebar, { ResourceMenuItems } from "./components/Sidebar.jsx";
        const noop = () => {};
        export const renderMenu = (hidden) => renderToStaticMarkup(<ResourceMenuItems hidden={hidden} />);
        export const render = (props) => renderToStaticMarkup(<Sidebar api={async () => ({ conversations: [], groups: [] })} user={{ name: "Ada Learner", email: "ada@example.com" }}
          appearance={{}} rail={false} sidebarOpen={false} setSidebarOpen={noop} setCollapsed={noop} brand={<span>VibhavGPT</span>} tierKey="free" tierLabel="Free"
          page="chat" go={noop} newChat={noop} newChatInGroup={noop} openConversation={noop} onOpenImageSession={noop} onOpenWritingTools={noop} onSignOut={noop} {...props} />);`,
      resolveDir: new URL("../../frontend/src/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      loader: "jsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", loader: { ".css": "empty" }, logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  });
  const dir = mkdtempSync(join(tmpdir(), "sidebar-render-"));
  try {
    const file = join(dir, "sidebar.cjs");
    writeFileSync(file, result.outputFiles[0].text);
    const { render, renderMenu } = createRequire(import.meta.url)(file);
    // render.menu(): the account menu's links (Apps and the store), which the closed menu does not put in the sidebar's markup.
    return Object.assign(render, { menu: renderMenu });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Every anchor in the markup, as { href, target, rel, text }. */
export function anchors(html) {
  return [...html.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attributes, inner]) => {
    const attribute = (name) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];
    return { href: attribute("href"), target: attribute("target"), rel: attribute("rel"), ariaLabel: attribute("aria-label"), text: inner.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").trim() };
  });
}

/** Sets browser-like globals (for example the desktop app's preload) for one piece of work, and restores them. */
export async function withGlobals(values, work) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try { return await work(); } finally {
    for (const [key, descriptor] of Object.entries(saved)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
}
