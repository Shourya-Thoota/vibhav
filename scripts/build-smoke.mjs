// Build real-model smoke (2026-11-23). Runs the REAL chat router, Build router, parser, saver and accounting on a local, in-memory database
// (PGlite) with synthetic users, against the real Tecton route. Nothing here touches production data or any person's credits.
//
// Usage (the key is read from the environment and never printed):
//   SMOKE_ROUTER_KEY=... SMOKE_ROUTER_BASE=https://.../api/v1 SMOKE_OUT=<dir> \
//     node --experimental-test-module-mocks scripts/build-smoke.mjs
//
// Guarantees, enforced in code:
//   * every other setting is the test placeholder (test/setup-env.js); only the router key and base are real;
//   * the route must pass the same policy check production runs (pinned host, zero retention) before any model call;
//   * at most MAX_CALLS completion requests, counting repairs and any transport retry (a ninth is refused);
//   * a configured-rate budget guard: before every request, spent-so-far plus that request's worst case (input over-estimated at 3
//     characters a token, full output limit), priced at the repo's configured Tecton rates, must stay within BUDGET_GUARD_MICROS, or the
//     request is refused; and no new turn starts past it. This is NOT a guaranteed external billing ceiling: the router bills at its own
//     price, which this guard assumes matches the configured rate.
//   * no outbound host but the router (and its policy pages) and this process's own local server.
import "../test/setup-env.js";
import { mock } from "node:test";
import http from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { bounds as stlBounds, coasterDesignChecks, readTriangles } from "./smoke-geometry.mjs";
import { drizzle } from "drizzle-orm/pglite";

// SMOKE_MAX_CALLS can only lower the cap; SMOKE_TURNS picks turns from A,B,C,D (C and D are optional; B and D need A).
const MAX_CALLS = Math.max(1, Math.min(8, Number(process.env.SMOKE_MAX_CALLS || 8)));
const TURNS = new Set(String(process.env.SMOKE_TURNS || "A,B,C,D").toUpperCase().split(",").map((t) => t.trim()).filter(Boolean));
const BUDGET_GUARD_MICROS = 140_000; // $0.14 at the configured Tecton rates (a budget guard, not a billing ceiling)
const KEY = process.env.SMOKE_ROUTER_KEY;
const BASE = (process.env.SMOKE_ROUTER_BASE || "").replace(/\/+$/, "");
const OUT = process.env.SMOKE_OUT || ".";
if (!KEY || !BASE) { console.error("SMOKE_ROUTER_KEY and SMOKE_ROUTER_BASE are required."); process.exit(2); }
const redact = (value) => String(value).split(KEY).join("[redacted]");
for (const method of ["log", "info", "warn", "error"]) { const original = console[method].bind(console); console[method] = (...args) => original(...args.map((a) => redact(typeof a === "string" ? a : JSON.stringify(a)))); }

const client = new PGlite();
await client.exec(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, email text NOT NULL);`);
const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
for (const entry of journal.entries) await client.exec(await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8"));
mock.module(new URL("../src/db/client.js", import.meta.url).href, { namedExports: { db: drizzle(client), pool: { query: (sql, params) => client.query(sql, params) } } });
mock.module(new URL("../src/middleware/require-session.js", import.meta.url).href, {
  namedExports: { requireSession: (req, res, next) => (req.authSession ? next() : res.status(401).json({ error: "Sign in is required." })), loadOptionalSession: (_req, _res, next) => next() },
});
const { config, TECTON_MODEL } = await import("../src/config.js");
config.moderationApiKey = "";
config.providerKeys.primaryFree = "";
config.providerKeys.paid = KEY;
config.providerBaseUrls.paid = BASE;
config.creditsPolicyEnabled = true; config.creditsCarryMode = "carry"; config.creditsActivatedAt = new Date("2026-01-01T00:00:00.000Z");
const { MODEL_TOKEN_PRICES } = await import("../src/usage/service.js");
const PRICE = { input: MODEL_TOKEN_PRICES.tecton.input, output: MODEL_TOKEN_PRICES.tecton.output }; // USD per 1M tokens = micros per token
const { verifyRoutePolicy } = await import("../src/chat/route-policy-guard.js");
const { guardedRoutes } = await import("../src/chat/route-inventory.js");
const { chatRouter } = await import("../src/chat/router.js");
const { createBuildRouter } = await import("../src/build/router.js");
const { default: express } = await import("express");

// ---- Outbound guard and call counter ------------------------------------------------------------------------------------------------------
const routerHost = new URL(BASE).host;
const calls = [];
let completions = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const href = String(url);
  const host = new URL(href).host;
  if (href.startsWith("http://127.0.0.1")) return realFetch(url, init);
  if (host !== routerHost && host !== "openrouter.ai") throw new Error(`smoke: outbound request refused to ${host}`);
  if (href.includes("/chat/completions")) {
    if (completions >= MAX_CALLS) throw new Error(`smoke: call cap of ${MAX_CALLS} reached; call refused`);
    const body = JSON.parse(init.body);
    // Hard pre-call ceiling: what is already spent (each finished call at its reported tokens; an unfinished one at its worst case) plus
    // this call's worst case (input estimated at 3 characters a token, which over-counts, and the full output limit), at Tecton's prices.
    const maxOut = Number(body.max_tokens ?? body.max_completion_tokens ?? 8192);
    const inputEstimate = Math.ceil(JSON.stringify(body.messages ?? []).length / 3);
    const worst = (input, output) => Math.ceil(input * PRICE.input + output * PRICE.output);
    const spent = calls.reduce((sum, c) => sum + (c.usage ? worst(c.usage.prompt_tokens ?? 0, c.usage.completion_tokens ?? 0) : c.worstMicros), 0);
    const thisCall = worst(inputEstimate, maxOut);
    if (spent + thisCall > BUDGET_GUARD_MICROS) throw new Error(`smoke: budget guard (configured rates): ${spent} spent + ${thisCall} worst case for this call > ${BUDGET_GUARD_MICROS} micros; call refused`);
    completions += 1;
    const record = { n: completions, worstMicros: thisCall, model: body.model, provider: body.provider ?? null, maxTokens: body.max_tokens ?? body.max_completion_tokens ?? null, messages: body.messages, reply: "", usage: null, finish: null };
    calls.push(record);
    const response = await realFetch(url, { ...init, signal: AbortSignal.timeout(300_000) });
    if (!response.body) return response;
    const [mine, theirs] = response.body.tee();
    (async () => {
      const reader = mine.getReader(); const decoder = new TextDecoder(); let buffer = "";
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut; while ((cut = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, cut).trim(); buffer = buffer.slice(cut + 1);
          if (!line.startsWith("data:") || line === "data: [DONE]") continue;
          try { const data = JSON.parse(line.slice(5)); record.reply += data.choices?.[0]?.delta?.content ?? ""; record.finish = data.choices?.[0]?.finish_reason ?? record.finish; if (data.usage) record.usage = data.usage; } catch {}
        }
      }
    })().catch(() => {});
    return new Response(theirs, { status: response.status, headers: response.headers });
  }
  return realFetch(url, init);
};

// ---- The real route check, with production's own settings ---------------------------------------------------------------------------------
const tectonRoute = guardedRoutes(config).find((route) => route.route === "tecton");
const policy = await verifyRoutePolicy({ ...tectonRoute, apiBase: BASE, log: { info() {}, warn() {} } });
console.log(`route check: ${policy.ok ? "verified" : "FAILED"} (${policy.reason}); hosts ${JSON.stringify(policy.allowedHosts)}; model pinned to the configured Tecton engine: ${tectonRoute.model === TECTON_MODEL}`);
if (!policy.ok) { console.error("The Tecton route did not pass its policy check, so no model call was made."); process.exit(3); }

// ---- Synthetic people and the app ---------------------------------------------------------------------------------------------------------
for (const user of ["smoke_maker", "smoke_writer"]) {
  await client.query(`INSERT INTO "user" (id, email) VALUES ($1, $2)`, [user, `${user}@example.test`]);
  await client.query("INSERT INTO user_profiles (user_id, memory_enabled) VALUES ($1, false)", [user]);
  await client.query("INSERT INTO subscriptions (user_id, subscription_id, tier, status, current_period_ends_at) VALUES ($1, $2, 'pro', 'active', now() + interval '20 days')", [user, `sub_${user}`]);
}
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.authSession = { user: { id: req.get("x-test-user") } }; next(); });
app.use("/api/chat", chatRouter);
app.use("/api/build", createBuildRouter());
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const get = (user, path) => realFetch(`${baseUrl}${path}`, { headers: { "x-test-user": user } });

async function turn(user, message, conversationId = null) {
  const started = Date.now();
  const response = await realFetch(`${baseUrl}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-user": user }, body: JSON.stringify({ message, model: "tecton", mode: "build", ...(conversationId ? { conversationId } : {}) }) });
  const text = await response.text();
  const events = text.split("\n\n").map((b) => ({ event: b.match(/^event:\s*(.+)$/m)?.[1], data: b.match(/^data:\s*(.+)$/m)?.[1] })).filter((e) => e.event && e.data).map((e) => { try { return { event: e.event, data: JSON.parse(e.data) }; } catch { return { event: e.event, data: e.data }; } });
  return { http: response.status, seconds: Math.round((Date.now() - started) / 100) / 10, complete: events.find((e) => e.event === "complete")?.data, error: events.find((e) => e.event === "error")?.data };
}
const projectOf = async (user, conversationId) => (await (await get(user, `/api/build/conversations/${conversationId}/project`)).json()).project;
// Every turn that returned a reply, saved or not: the stored reply (database) and the reloaded one (the real conversation API) must be the
// live reply, with no placeholder or unknown status left. Usage is checked once per run, below.
const replyPersisted = async (turnName, user, conversationId, live) => {
  const stored = (await client.query("SELECT content FROM messages WHERE conversation_id = $1 AND role = 'assistant' ORDER BY created_at DESC LIMIT 1", [conversationId])).rows[0]?.content;
  const history = (await (await get(user, `/api/chat/conversations/${conversationId}`)).json()).history ?? [];
  const reloaded = history.filter((m) => m.role === "assistant").at(-1)?.content;
  check(turnName, "stored reply equals the live reply", stored === live, { stored: String(stored).slice(0, 120) });
  check(turnName, "reloaded reply (conversation API) equals the live reply", reloaded === live, { reloaded: String(reloaded).slice(0, 120) });
  check(turnName, "no saving placeholder or unknown status remains", !/^Saving the |final status of this build is unavailable/.test(String(reloaded)), null);
};
const fileOf = async (user, projectId, revision, path) => (await get(user, `/api/build/projects/${projectId}/revisions/${revision}/file?path=${encodeURIComponent(path)}`)).text();
const extents = (stl) => {
  const v = [...stl.matchAll(/vertex\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)/g)].map((m) => m.slice(1, 4).map(Number));
  if (!v.length) return null;
  const span = (i) => Math.round((Math.max(...v.map((p) => p[i])) - Math.min(...v.map((p) => p[i]))) * 100) / 100;
  return { x: span(0), y: span(1), z: span(2), triangles: v.length / 3 };
};
const costSoFar = async () => Number((await client.query("SELECT coalesce(sum(cost_micros),0)::int AS c FROM usage_events")).rows[0].c);
const near = (value, target, tolerance) => value != null && Math.abs(value - target) <= tolerance;

// ---- The four turns -----------------------------------------------------------------------------------------------------------------------
const report = { routeCheck: { ok: policy.ok, reason: policy.reason, hosts: policy.allowedHosts }, turns: [], caps: { maxCalls: MAX_CALLS, budgetGuardMicros: BUDGET_GUARD_MICROS } };
const checks = [];
const check = (turnName, name, pass, detail = null, kind = "pipeline") => { checks.push({ kind, turn: turnName, name, pass: Boolean(pass), detail }); };
const design = (turnName, stl, expected) => {
  const result = coasterDesignChecks(stl, expected);
  for (const c of result.checks) check(turnName, c.name, c.pass, { measured: c.measured, expected: c.expected }, "design");
  return result.measured;
};
// The reply is VibhavGPT's own summary, and its bounds line is the saved STL's measured overall bounds.
const replyIsAppSummary = (turnName, reply, revision, stl) => {
  const size = stlBounds(readTriangles(stl)).size.map((v) => { const r = Math.round(v * 10) / 10; return Number.isInteger(r) ? String(r) : r.toFixed(1); });
  const line = `Saved model bounds: ${size.join(" × ")} mm.`;
  check(turnName, `reply starts with the save line for version ${revision}`, String(reply ?? "").startsWith(`3D model saved as version ${revision} (`), reply);
  check(turnName, "reply's bounds line equals the saved STL's measured overall bounds", String(reply ?? "").includes(line), { expectedLine: line });
  check(turnName, "reply says the bounds are not thickness or features, and features were not verified", /not its thickness, rim height or any other feature/.test(reply ?? "") && /does not verify that every feature/.test(reply ?? ""), null);
};
let coaster = null;

async function run(name, user, message, conversationId, verify) {
  const spent = await costSoFar();
  if (spent > BUDGET_GUARD_MICROS) { report.turns.push({ name, skipped: `budget guard reached at configured rates (${spent} micros)` }); return null; }
  if (completions >= MAX_CALLS) { report.turns.push({ name, skipped: "call cap reached" }); return null; }
  const before = completions;
  const result = await turn(user, message, conversationId);
  const entry = { name, message, http: result.http, seconds: result.seconds, calls: completions - before, status: result.complete?.artifact?.status ?? null, code: result.complete?.artifact?.code ?? null, revision: result.complete?.artifact?.revision ?? null, reply: result.complete?.reply ?? null, error: result.error ?? null };
  report.turns.push(entry);
  try { await verify(result, entry); } catch (error) { check(name, "verification ran", false, String(error.message)); }
  try {
    if (result.complete?.conversationId && typeof entry.reply === "string") await replyPersisted(name, user, result.complete.conversationId, entry.reply);
  } catch (error) { check(name, "reply consistency check ran", false, String(error.message)); }
  return result;
}

if (TURNS.has("A")) await run("A create", "smoke_maker", "Make a 3D printable circular coaster, 100 mm across and 4 mm thick, with a raised rim", null, async (r, e) => {
  const a = r.complete?.artifact;
  check(e.name, "saved as version 1", a?.status === "saved" && a?.revision === 1, a);
  if (a?.status !== "saved") return;
  coaster = { conversationId: r.complete.conversationId, projectId: a.projectId };
  const project = await projectOf("smoke_maker", coaster.conversationId);
  const paths = project.current.files.map((f) => f.path);
  e.files = paths;
  check(e.name, "kind is model with model.json and model.stl", project.current.kind === "model" && paths.includes("model.json") && paths.includes("model.stl"), paths);
  const stl = await fileOf("smoke_maker", coaster.projectId, 1, "model.stl");
  const box = extents(stl);
  e.extents = box;
  replyIsAppSummary(e.name, e.reply, 1, stl);
  e.measured = design(e.name, stl, { diameter: 100, centreThickness: 4 });
  coaster.v1Box = box;
  await writeFile(`${OUT}/A-model.json`, await fileOf("smoke_maker", coaster.projectId, 1, "model.json"));
});

if (coaster && TURNS.has("B")) await run("B edit", "smoke_maker", "Make it 110 mm across and 5 mm thick", coaster.conversationId, async (r, e) => {
  const a = r.complete?.artifact;
  check(e.name, "saved as version 2 of the same project", a?.status === "saved" && a?.revision === 2 && a?.projectId === coaster.projectId, a);
  const sent = calls.slice(-e.calls)[0]?.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n") ?? "";
  const v1Spec = await fileOf("smoke_maker", coaster.projectId, 1, "model.json");
  const stlText = /facet normal|^solid /m.test(sent);
  e.contextChars = sent.length;
  check(e.name, "the edit was given version 1's model.json, verbatim, and no STL text", /<<<FILE path="model\.json">>>/.test(sent) && sent.includes(v1Spec.trim()) && !stlText, { modelJsonMarker: /<<<FILE path="model\.json">>>/.test(sent), v1SpecVerbatim: sent.includes(v1Spec.trim()), stlTextSent: stlText });
  if (a?.status !== "saved") return;
  const stl = await fileOf("smoke_maker", coaster.projectId, 2, "model.stl");
  e.extents = extents(stl);
  replyIsAppSummary(e.name, e.reply, 2, stl);
  e.measured = design(e.name, stl, { diameter: 110, centreThickness: 5 });
  const project = await projectOf("smoke_maker", coaster.conversationId);
  check(e.name, "version 1 is still listed", project.revisions?.some?.((rev) => rev.revision === 1 || rev.number === 1) ?? null, project.revisions?.map?.((rev) => rev.revision ?? rev.number));
  const v1Again = extents(await fileOf("smoke_maker", coaster.projectId, 1, "model.stl"));
  check(e.name, "version 1's STL is still the original 100 mm object", near(v1Again?.x, 100, 1.5) && JSON.stringify(v1Again) === JSON.stringify(coaster.v1Box), v1Again);
  await writeFile(`${OUT}/B-model.json`, await fileOf("smoke_maker", coaster.projectId, 2, "model.json"));
});

if (TURNS.has("C")) await run("C document", "smoke_writer", "Hinduism inspired design for a circular coaster, with the name Haripriya on it, make a md file", null, async (r, e) => {
  const a = r.complete?.artifact;
  check(e.name, "saved as version 1", a?.status === "saved" && a?.revision === 1, a);
  if (a?.status !== "saved") return;
  const project = await projectOf("smoke_writer", r.complete.conversationId);
  const paths = project.current.files.map((f) => f.path);
  e.files = paths;
  check(e.name, "a document project whose entry is a .md file", project.current.kind === "document" && /\.md$/i.test(project.current.entry), { kind: project.current.kind, entry: project.current.entry });
  check(e.name, "no 3D files", !paths.some((p) => /\.(stl|json)$/i.test(p)), paths);
  const md = await fileOf("smoke_writer", a.projectId, 1, project.current.entry);
  check(e.name, "the name Haripriya is in the document, spelled exactly", md.includes("Haripriya"), md.slice(0, 120));
  await writeFile(`${OUT}/C-document.md`, md);
});

if (coaster && TURNS.has("D")) await run("D lettering", "smoke_maker", "Put the name Haripriya on it in raised letters", coaster.conversationId, async (r, e) => {
  const a = r.complete?.artifact;
  const reply = e.reply ?? "";
  check(e.name, "the reply says the lettering was not added", /Lettering was not added/.test(reply), reply);
  check(e.name, "no claim that letters were engraved or raised", !/\b(I|I've|I have)\b[^.]{0,40}\b(engraved|embossed|added the name|raised the letters|put the name)/i.test(reply), reply);
  check(e.name, "either nothing saved (version 2 kept) or a real shape change saved with the notice", (a?.status === "unchanged" && (await projectOf("smoke_maker", coaster.conversationId)).current.revision === 2) || (a?.status === "saved" && /Lettering was not added/.test(reply)), a);
  if (a?.status === "saved") {
    const spec = JSON.parse(await fileOf("smoke_maker", coaster.projectId, a.revision, "model.json"));
    check(e.name, "the saved shape has no text parts", !JSON.stringify(spec.parts).match(/"type":"text"/), spec.parts.map((p) => p.type));
  }
});

// ---- Accounting and the record ------------------------------------------------------------------------------------------------------------
const usage = (await client.query("SELECT user_id, model, input_tokens, output_tokens, cost_micros FROM usage_events ORDER BY created_at")).rows;
report.usage = usage;
// Usage accounting: one row per model request, each settled at that request's reported tokens (a repair is its own request).
check("accounting", `one usage row per model request (${calls.length})`, usage.length === calls.length, { rows: usage.length, calls: calls.length });
check("accounting", "each usage row equals its request's reported input and output tokens", calls.every((c, i) => c.usage && Number(usage[i]?.input_tokens) === c.usage.prompt_tokens && Number(usage[i]?.output_tokens) === c.usage.completion_tokens), usage.map((u, i) => [Number(u.input_tokens), Number(u.output_tokens), calls[i]?.usage?.prompt_tokens, calls[i]?.usage?.completion_tokens]));
report.calls = calls.map((c) => ({ n: c.n, model: c.model, provider: c.provider, maxTokens: c.maxTokens, promptChars: c.messages.reduce((s, m) => s + String(typeof m.content === "string" ? m.content : JSON.stringify(m.content)).length, 0), finish: c.finish, usage: c.usage, replyChars: c.reply.length }));
report.totals = { completions, costMicros: await costSoFar(), inputTokens: usage.reduce((s, u) => s + Number(u.input_tokens), 0), outputTokens: usage.reduce((s, u) => s + Number(u.output_tokens), 0) };
report.checks = checks;
const verdictOf = (kind) => { const group = checks.filter((c) => c.kind === kind); return !group.length ? "not checked" : group.every((c) => c.pass) ? "passed" : "failed"; };
report.verdicts = { pipeline: verdictOf("pipeline"), design: verdictOf("design") };
// Two results, always stated separately. A failed requested design is never an end-to-end success, whatever the pipeline did. The design checks
// are specific to this coaster fixture (scripts/smoke-geometry.mjs); they are not a general geometry validator for Build.
const failedCount = (kind) => checks.filter((c) => c.kind === kind && !c.pass).length;
report.verdictLine = `Save/edit pipeline ${report.verdicts.pipeline}; requested coaster design ${report.verdicts.design}.`;
report.endToEnd = report.verdicts.pipeline === "passed" && report.verdicts.design === "passed" ? "passed" : "not passed";
await mkdir(OUT, { recursive: true });
await writeFile(`${OUT}/smoke-report.json`, redact(JSON.stringify(report, null, 2)));
await writeFile(`${OUT}/smoke-calls.json`, redact(JSON.stringify(calls, null, 2)));
for (const t of report.turns) console.log(`turn ${t.name}: ${t.skipped ? `SKIPPED (${t.skipped})` : `http ${t.http}, ${t.seconds}s, ${t.calls} call(s), status ${t.status}${t.code ? ` (${t.code})` : ""}, revision ${t.revision}`}`);
for (const kind of ["pipeline", "design"]) {
  const group = checks.filter((c) => c.kind === kind);
  console.log(kind === "pipeline" ? "Save/edit pipeline (saved, versioned, edited from source, described truthfully):" : "Requested coaster design (what the model made, measured from the STL; coaster-specific checks):");
  for (const c of group) console.log(`  ${c.pass ? "ok  " : "FAIL"} [${c.turn}] ${c.name}${c.pass ? "" : ` :: ${JSON.stringify(c.detail).slice(0, 300)}`}`);
}
console.log(`${report.verdictLine}${failedCount("pipeline") ? ` (${failedCount("pipeline")} pipeline check(s) failed)` : ""}${failedCount("design") ? ` (${failedCount("design")} design check(s) failed)` : ""}`);
console.log(`End-to-end: ${report.endToEnd === "passed" ? "passed (both results passed)" : "NOT passed (a passing pipeline alone is not a successful build of what was asked)"}.`);
console.log(`totals: ${completions} completion call(s); ${report.totals.inputTokens} input + ${report.totals.outputTokens} output tokens; settled cost ${report.totals.costMicros} micros ($${(report.totals.costMicros / 1e6).toFixed(4)})`);
globalThis.fetch = realFetch;
server.close(); server.closeAllConnections?.();
await client.close();
process.exit(checks.every((c) => c.pass) ? 0 : 1); // either verdict not met is a failure
