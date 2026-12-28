// Run with node --import ./test/setup-env.js scripts/extensions-inventory.mjs
import { TOOLKIT_METADATA } from "../src/connectors/composio-adapter.js";
import { toolsForConnector } from "../src/connectors/tool-directory.js";
import { PLANNED_CONNECTORS } from "../frontend/src/components/extensions/planned-connectors.js";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const published = Object.values(TOOLKIT_METADATA).filter(c => c.catalogVisible !== false);
const names = new Set();
const rows = [["ID","Service","Category","Implementation","Auth","Configuration","Permissions","Advertised","Chat tools","Unavailable or alternate names","Automated","Provider","Public toolkit documentation (exact slug check 2026-12-12)","Release gate"]];
for (const service of [...published, ...PLANNED_CONNECTORS]) {
  const {id, name, category, authType} = service;
  assert(!names.has(id), id);
  names.add(id);
  const tools = toolsForConnector(id);
  const advertised = [...(service.readActions ?? []), ...(service.writeActions ?? [])];
  const gaps = advertised.filter(n => !tools.some(t => t.name === n));
  const aliases = {gmail_list_messages:"search_emails",google_calendar_list_events:"list_calendar_events",google_calendar_create_event:"create_calendar_event",google_docs_get_document:"read_google_doc",github_search_code:"find_repository",github_commit_files:"stage_commit_edit (one file)",weather_get_current:"weather",weather_get_forecast:"weather",web_search_query:"web_search"};
  const system = authType === "system";
  if (authType) assert(tools.length, id);
  else assert(!tools.length, id);
  rows.push([id,name,category,authType ? "Published" : "Planned", authType || "No app adapter",
    system ? "Built-in service configuration" : authType ? "COMPOSIO_API_KEY and user grant" : "Verify " + id + " toolkit, auth setup and permitted schemas",
    system ? "System" : id === "outlook" ? "Mail.Read for content / Mail.Send to send" : authType ? "Enabled owner grant. Provider scopes required. Confirm writes." : "Unmapped",
    advertised.join(" "), tools.map(t=>t.name+" ("+t.risk+")").join(" "),
    authType ? gaps.map(n=>n+" → "+(aliases[n] || "no chat input schema")).join("; ") : "No reviewed provider mappings or chat schemas",
    authType ? "Registry coverage only" : "Excluded from registry", "Not exercised",
    system ? "Built in" : ["amazon","rippling","1password"].includes(id) ? "No exact public slug match" : "https://docs.composio.dev/toolkits/" + id,
    system ? "Check configured backend" : authType ? "Verify account, scopes and provider results" : "Needs approved adapter, scope review, chat routing and tests"]);
}
assert.equal(names.size, 212);
writeFileSync("docs/extensions-inventory.csv", rows.map(r=>r.map(x=>'"'+String(x).replaceAll('"','""')+'"').join(",")).join("\n")+"\n");
console.log(published.length, PLANNED_CONNECTORS.length, published.reduce((n,c)=>n+toolsForConnector(c.id).length,0));
