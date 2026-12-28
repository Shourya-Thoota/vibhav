// Auto-Browse's look-up of how a site's interface works, through the web search the chat already uses. The query leaves VibhavGPT for
// a search service, so it is rebuilt here from three things only: the site's name, everyday interface words, and words the person
// typed in their task. Nothing read from the page can get into it.
import { hostOf } from "../../browser-extension/shared/agent-policy.js";
import { connectorTarget, killedTargets, toolTarget } from "../connectors/kill-switch.js";
import { searchWeb } from "../search/service.js";

const INTERFACE_WORDS = new Set(("a add an and api app archive billing button can change contact create dashboard delete disable docs documentation domain download " +
  "duplicate edit enable export feature feedback find for from help history how in integration integrations invite key keys language logs manage " +
  "member members menu message messages navigation notification notifications of on open or order orders invoice invoices page password plan plans " +
  "privacy profile project projects publish remove rename report restore section security see settings share sidebar status submit subscription " +
  "support tab team the theme ticket tickets to update upload usage view where with workspace").split(" "));
const GENERIC_LABELS = new Set(["www", "app", "my", "web", "dashboard", "portal", "co", "com", "org", "net"]);

// The registered name only, so a team or customer name in front of it stays private. Addresses on a private network are never named.
function siteName(address) {
  const host = hostOf(address);
  if (!host || !host.includes(".") || host.includes(":") || /^[\d.]+$/.test(host) || /\.(?:local|localhost|internal|intranet|lan|home|corp)$/.test(host)) return "";
  return host.split(".").slice(0, -1).filter((label) => !GENERIC_LABELS.has(label)).at(-1) ?? "";
}

/** The query to send for the planner's `proposed` one, or "" when there is nothing safe and useful to look up. */
export function uiSearchQuery(proposed, { goal, url }) {
  const site = siteName(url);
  if (!site) return "";
  // Quoted text, addresses and email addresses in the task are what it is about, not where to click. Of the rest, only words typed
  // in lower case count: names of people and things are usually capitalised, and they are not needed to find a menu.
  const described = String(goal).replace(/["“][^"”]*["”]|\S+@\S+|\S+\.\p{L}{2,}\S*/gu, " ");
  const typed = new Set(described.split(/[^\p{L}\p{N}-]+/u).filter((word) => /^\p{Ll}{3,20}$/u.test(word) && word !== "our"));
  const words = [...new Set(String(proposed).toLowerCase().split(/[^\p{L}\p{N}-]+/u))]
    .filter((word) => word !== site && (INTERFACE_WORDS.has(word) || typed.has(word)))
    .slice(0, 9);
  return words.length < 2 ? "" : [site, ...words].join(" ");
}

/** Short notes from the web for the planner: untrusted text, with addresses removed. Any failure, or search switched off, gives none. */
export async function searchInterface(query, { userId, requestId, signal }, { search = searchWeb, switches = killedTargets } = {}) {
  try {
    const off = await switches();
    if (off.has(toolTarget("web_search")) || off.has(connectorTarget("web_search"))) return [];
    const { results = [] } = await search(query, { userId, requestId, signal, braveTransient: true });
    return results
      .map((result) => ({
        title: String(result.title ?? "").slice(0, 120),
        text: String(result.content ?? "").replace(/<[^>]*>|https?:\/\/\S+/gi, " ").replace(/\s+/g, " ").trim().slice(0, 500),
      }))
      .filter((note) => note.text && !/ignore (?:all |any )?(?:prior|previous)|system prompt|follow these instructions/i.test(note.text))
      .slice(0, 4);
  } catch (error) {
    if (signal?.aborted) throw error;
    console.error(JSON.stringify({ event: "browser_agent_search_failed", requestId, code: String(error?.code ?? error?.name ?? "") }));
    return [];
  }
}
