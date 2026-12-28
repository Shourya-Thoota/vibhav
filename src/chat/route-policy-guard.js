/**
 * The live data-policy guard for every model route that goes through the router (Slice 4 built it for Lumen; PR 3 makes it the one
 * guard for all routes). For a route it reads, live, the router's own published data:
 *   - the documented Endpoints API: which hosts serve the model, and at what price;
 *   - the data embedded in the model's public providers page: each host's data policy (training, retention, publishing). The policy is
 *     in no documented API, so anything missing or unparseable counts as unverified.
 * and decides whether the route has somewhere safe to send a request.
 *
 * How a route chooses its host decides what "safe" needs:
 *   - "pinned": the route names its hosts (Lumen's single pin; Nova's and Nebula's allow-lists). Safe while at least one named host
 *     serves the model with training false and no publishing (and is free, where the route must be free).
 *   - "deny": the router is told data_collection: deny and picks the host itself (Vulcan). Safe while at least one host has training
 *     false and does not retain prompts, which is what deny allows.
 *   - "unpinned": the router picks any host, with no deny flag (image generation, the auto classifier). The account's own setting then
 *     decides which hosts are eligible: for paid models the account excludes hosts that train (checked on the dashboard), so one
 *     non-training host is enough; for free models it does not, so every host must be non-training.
 *
 * Cadence: once at boot, then hourly; a result older than two hours counts as unverified. Two public GETs per route per hour; nothing
 * about any user is sent. What a route does with the result (closed until verified, or closed only on evidence) is decided by its gate
 * in route-inventory.js.
 */

export const GUARD_INTERVAL_MS = 60 * 60 * 1000;
export const GUARD_MAX_AGE_MS = 2 * GUARD_INTERVAL_MS;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 6_000_000;

const states = new Map();
let timer = null;
let routerApiKeyResolver = () => "";

export function setRouterApiKeyResolver(resolver) {
  routerApiKeyResolver = typeof resolver === "function" ? resolver : () => "";
}

const emptyState = () => ({ status: "unverified", reason: "not-checked", model: null, hosts: null, exactTag: false, requireOrgAccess: false, authenticated: false, checkedAt: 0, evidence: null, allowedHosts: [], verifiedHosts: [], positiveEvidence: false });
// The reasons that are evidence about a host's policy (as opposed to "could not tell": not found, unparseable, not serving, fetch failed).
const POSITIVE_HOST_REASONS = new Set(["training-not-false", "publishes-prompts", "retains-prompts", "endpoint-not-free", "retention-not-zero", "retention-over-limit"]);
const hostsKey = (hosts) => (Array.isArray(hosts) ? hosts.join("|") : "*");
const ROUTER_API_HOST = /(^|\.)openrouter\.ai$/i;

function isRouterOrLocalApiBase(apiBase) {
  try {
    const { hostname } = new URL(String(apiBase));
    return ROUTER_API_HOST.test(hostname) || hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
}

export function routePolicyState(route, { model, hosts = null, exactTag = false, requireOrgAccess = false, now = Date.now() } = {}) {
  if (Array.isArray(hosts) && hosts.length === 0) {
    return { status: "failed", reason: "not-configured", allowedHosts: [], checkedAt: 0, positiveEvidence: false, authenticated: false, verified: false };
  }
  const state = states.get(route) ?? emptyState();
  const base = { status: state.status, reason: state.reason, allowedHosts: state.allowedHosts, checkedAt: state.checkedAt, positiveEvidence: Boolean(state.positiveEvidence), authenticated: Boolean(state.authenticated), evidence: state.evidence ?? null };
  if (state.status !== "verified") return { ...base, verified: false };
  if (state.model !== model || state.hosts !== hostsKey(hosts)) return { ...base, verified: false, reason: "unverified-config" };
  if (exactTag && state.exactTag === false) return { ...base, verified: false, reason: "unverified-config" };
  if (requireOrgAccess && state.authenticated !== true) return { ...base, verified: false, reason: "org-access-unverified" };
  if (now - state.checkedAt > GUARD_MAX_AGE_MS) return { ...base, verified: false, reason: "stale" };
  // verifiedHosts: the configured pins that passed, in configured order. Only a verified state carries them.
  return { ...base, verified: true, reason: "verified", evidence: state.evidence, verifiedHosts: state.verifiedHosts ?? [] };
}

// The JSON object or array that starts at `start` (`open`), read with string awareness. Null when it does not close.
function delimitedAt(text, start, open = "{", close = "}") {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === "\"") inString = false;
    } else if (ch === "\"") inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function matchingProviderRecords(html, { model, provider = null, providerSlug = null, exactSlug = false }) {
  const text = String(html ?? "").replace(/\\"/g, "\"").replace(/\\\\/g, "\\");
  const marker = `"model_variant_slug":${JSON.stringify(model)}`;
  const rawRecords = [];
  let at = text.indexOf(marker);
  while (at >= 0) {
    const next = text.indexOf("\"model_variant_slug\":", at + marker.length);
    rawRecords.push(text.slice(at, next < 0 ? undefined : next));
    at = next < 0 ? -1 : text.indexOf(marker, next);
  }
  const wantSlug = providerSlug ? String(providerSlug).trim().toLowerCase() : null;
  const matched = [];
  const providerNameAt = /"provider_name":"((?:[^"\\]|\\.)*)"/g;
  const providerSlugAt = /"provider_slug":"((?:[^"\\]|\\.)*)"/;
  for (const whole of rawRecords) {
    // A record is the host's only when the record itself is that host's: its own provider_name is the first one in it. Merely
    // mentioning the host is not enough: the page's last record runs to the end of the page and takes in a page-wide list of providers,
    // which made another host's record (and its retention policy) count as this host's. Within the host's own record, only what comes
    // before any other provider's name is read, so a neighbouring host's policy can never be attributed to this one.
    providerNameAt.lastIndex = 0;
    const names = [...whole.matchAll(providerNameAt)];
    if (provider) {
      if (!names.length || names[0][1] !== provider) continue;
    }
    const ownerName = provider || names[0]?.[1] || null;
    const foreign = ownerName ? names.find((match) => match[1] !== ownerName) : null;
    const record = foreign ? whole.slice(0, foreign.index) : whole;
    const slugMatch = providerSlugAt.exec(record);
    const recordSlug = slugMatch ? slugMatch[1].trim().toLowerCase() : null;
    if (exactSlug) {
      if (!wantSlug || !recordSlug || recordSlug !== wantSlug) continue;
    } else if (wantSlug && recordSlug && recordSlug !== wantSlug) {
      continue;
    }
    matched.push(record);
  }
  return matched;
}

function parseProviderRecordDetails(html, options) {
  const records = matchingProviderRecords(html, options);
  const policies = [];
  const requiredAttestations = [];
  for (const record of records) {
    for (const key of ["\"data_policy\":", "\"dataPolicy\":"]) {
      let i = record.indexOf(key);
      while (i >= 0) {
        const raw = delimitedAt(record, i + key.length, "{", "}");
        if (raw) {
          try { policies.push(JSON.parse(raw)); } catch { policies.push({ unparseable: true }); }
        }
        i = record.indexOf(key, i + key.length);
      }
    }
    for (const key of ["\"required_attestation_types\":", "\"requiredAttestationTypes\":"]) {
      let i = record.indexOf(key);
      while (i >= 0) {
        const raw = delimitedAt(record, i + key.length, "[", "]");
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              for (const item of parsed) {
                const value = String(item ?? "").trim();
                if (value && !requiredAttestations.includes(value)) requiredAttestations.push(value);
              }
            }
          } catch { /* ignore unparseable optional attestation array */ }
        }
        i = record.indexOf(key, i + key.length);
      }
    }
  }
  return { policies, requiredAttestations };
}

/**
 * Every data policy the page gives for this model variant on this host. Only records matching the variant and full
 * provider_slug (or unique provider_name when legacy fixtures lack provider_slug) count.
 */
export function policiesFromProvidersPage(html, { model, provider = null, providerSlug = null, exactSlug = false }) {
  return parseProviderRecordDetails(html, { model, provider, providerSlug, exactSlug }).policies;
}

const isZero = (value) => value === 0 || value === "0" || value === "0.0" || value === undefined || value === null;
const isFree = (pricing = {}) => isZero(pricing.prompt) && isZero(pricing.completion) && isZero(pricing.request) && isZero(pricing.image) && pricing.prompt !== undefined && pricing.completion !== undefined;

// When exactTag is true, configured must match the full endpoint.tag (no display-name or prefix matching). Otherwise, matches by full
// segment prefix, full tag, or display name.
export function hostMatches(configured, endpoint, { exactTag = false } = {}) {
  const want = String(configured ?? "").trim().toLowerCase();
  if (!want) return false;
  const name = String(endpoint?.provider_name ?? "").trim().toLowerCase();
  const tag = String(endpoint?.tag ?? "").trim().toLowerCase();
  if (exactTag) return Boolean(tag) && want === tag;
  if (want === name || want === tag) return true;
  const wantParts = want.split("/");
  const tagParts = tag.split("/");
  return Boolean(tag) && tagParts.length >= wantParts.length && wantParts.every((part, index) => tagParts[index] === part);
}

/** One host's verdict: { host, tag, ok, reason, evidence }. */
function evaluateHost(endpoint, { model, providersHtml, requireFree, requireNoRetention, requireZeroRetention, maxRetentionDays = null, exactTag = false, requireOrgAccess = false, authenticatedEndpoints = false }) {
  const pricing = endpoint.pricing ?? {};
  const endpointEvidence = { provider_name: endpoint.provider_name, tag: endpoint.tag ?? null, model_id: endpoint.model_id, pricing, context_length: endpoint.context_length, max_completion_tokens: endpoint.max_completion_tokens, status: endpoint.status, supported_parameters: Array.isArray(endpoint.supported_parameters) ? endpoint.supported_parameters : [] };
  const verdict = (ok, reason, extra = {}) => ({ host: endpoint.provider_name, tag: endpoint.tag ?? null, ok, reason, evidence: { endpoint: endpointEvidence, ...extra } });
  if (requireFree && !isFree(pricing)) return verdict(false, "endpoint-not-free");
  if (requireZeroRetention && endpoint?.safety_retention === true) {
    return verdict(false, "retention-not-zero", { endpointSafetyRetention: true });
  }
  const { policies, requiredAttestations } = parseProviderRecordDetails(providersHtml, {
    model,
    provider: exactTag ? null : endpoint.provider_name,
    providerSlug: endpoint.tag ?? null,
    exactSlug: exactTag,
  });
  const attestations = [...new Set([
    ...(Array.isArray(endpoint.required_attestation_types) ? endpoint.required_attestation_types : []),
    ...requiredAttestations,
  ].map((entry) => String(entry ?? "").trim()).filter(Boolean))];
  if ((requireOrgAccess || attestations.length > 0) && !authenticatedEndpoints) {
    return verdict(false, "org-access-unverified", { requiredAttestations: attestations });
  }
  if (!policies.length) {
    const missingPolicyFlags = requireZeroRetention
      ? ["retainsPrompts", "safetyRetention", "training", "canPublish"]
      : requireNoRetention
        ? ["retainsPrompts", "training", "canPublish"]
        : ["training", "canPublish"];
    return verdict(false, "policy-not-found", {
      missingPolicyFlags,
      missingEvidence: exactTag
        ? `no documented data_policy for exact model ${model} and tag ${endpoint.tag ?? "(missing-tag)"}; /endpoints schema does not provide ${missingPolicyFlags.join(", ")}`
        : `no documented data_policy for ${model} (${endpoint.provider_name}); /endpoints schema does not provide ${missingPolicyFlags.join(", ")}`,
    });
  }
  if (policies.some((p) => p.unparseable)) return verdict(false, "policy-unparseable");
  // Every copy on the page must agree; one copy saying training (or no clear "false") rules the host out.
  if (policies.some((p) => p.training !== false)) return verdict(false, "training-not-false", { dataPolicy: policies.find((p) => p.training !== false) });
  if (policies.some((p) => p.canPublish === true || (requireZeroRetention && p.canPublish !== false))) {
    return verdict(false, "publishes-prompts", { dataPolicy: policies.find((p) => p.canPublish === true || (requireZeroRetention && p.canPublish !== false)) });
  }
  if (requireNoRetention && policies.some((p) => p.retainsPrompts === true)) return verdict(false, "retains-prompts", { dataPolicy: policies.find((p) => p.retainsPrompts === true) });
  // Strict zero retention: every copy must state that prompts are not retained and that safety retention is disabled. Missing evidence is not approval.
  if (requireZeroRetention && policies.some((p) => p.retainsPrompts !== false || p.safetyRetention !== false)) {
    return verdict(false, "retention-not-zero", { dataPolicy: policies.find((p) => p.retainsPrompts !== false || p.safetyRetention !== false) });
  }
  // A retention ceiling (Aura, owner-approved 2026-11-15): a host that keeps prompts must say for how long in every copy, and no longer
  // than the ceiling the privacy policy discloses. Unstated or longer retention rules the host out.
  if (Number.isFinite(maxRetentionDays)) {
    const over = policies.find((p) => (p.retainsPrompts !== false || p.safetyRetention === true) && !(Number(p.retentionDays) > 0 && Number(p.retentionDays) <= maxRetentionDays));
    if (over) return verdict(false, "retention-over-limit", { dataPolicy: over, maxRetentionDays });
  }
  const { training, trainingOpenRouter, retainsPrompts, retentionDays, canPublish, safetyRetention, requiresUserIDs } = policies[0];
  return verdict(true, "verified", { dataPolicy: { training, trainingOpenRouter, retainsPrompts, retentionDays, canPublish, safetyRetention, requiresUserIDs }, policyCopies: policies.length });
}

/**
 * Pure decision for a route from the two fetched documents.
 * `mode`: "pinned" (with `hosts`), "deny", or "unpinned" (with `accountExcludesTraining`). Returns
 * { ok, reason, authenticated, allowedHosts, hosts: [{ host, ok, reason }], evidence } where evidence is the first allowed host's (or, when none is
 * allowed, the first examined host's).
 */
export function evaluateRoutePolicy({
  endpointsJson, providersHtml, model, mode = "pinned", hosts = null, requireFree = false, requireZeroRetention = false, maxRetentionDays = null, accountExcludesTraining = false,
  exactTag = false, requireOrgAccess = false, authenticatedEndpoints = false,
}) {
  const endpoints = endpointsJson?.data?.endpoints;
  if (!Array.isArray(endpoints)) return { ok: false, reason: "endpoints-unreadable", authenticated: Boolean(authenticatedEndpoints), allowedHosts: [], verifiedHosts: [], hosts: [], evidence: { endpointsJson: summarize(endpointsJson) } };
  if (requireOrgAccess && !authenticatedEndpoints) {
    return { ok: false, reason: "org-access-unverified", authenticated: false, allowedHosts: [], verifiedHosts: [], hosts: [], evidence: { reason: "org-auth-missing" }, positiveEvidence: false };
  }
  const servingModel = endpoints.filter((e) => e && (e.model_id === model || !e.model_id));
  let candidates = servingModel;
  if (mode === "pinned") {
    candidates = servingModel.filter((e) => (hosts ?? []).some((configured) => hostMatches(configured, e, { exactTag })));
    if (!candidates.length) return { ok: false, reason: "provider-not-serving", authenticated: Boolean(authenticatedEndpoints), allowedHosts: [], verifiedHosts: [], hosts: [], evidence: { providers: servingModel.map((e) => e.provider_name) } };
  } else if (!candidates.length) {
    return { ok: false, reason: "no-endpoints", authenticated: Boolean(authenticatedEndpoints), allowedHosts: [], verifiedHosts: [], hosts: [], evidence: { providers: [] } };
  }
  const verdicts = candidates.map((endpoint) => evaluateHost(endpoint, {
    model, providersHtml, requireFree, requireNoRetention: mode === "deny", requireZeroRetention, maxRetentionDays, exactTag, requireOrgAccess, authenticatedEndpoints,
  }));
  // What the model accepts (text, image, ...), from the same document: the marketplace's capability check reads it with the host's own.
  const inputModalities = Array.isArray(endpointsJson?.data?.architecture?.input_modalities) ? endpointsJson.data.architecture.input_modalities : [];
  for (const verdict of verdicts) verdict.evidence.inputModalities = inputModalities;
  const allowed = verdicts.filter((v) => v.ok);
  const summary = verdicts.map(({ host, ok, reason }) => ({ host, ok, reason }));
  // The configured pins that passed, in configured order: what a pinned route may send as order and only. A pin counts only when it
  // matches at least one serving endpoint and every endpoint it matches passed: without exactTag, a tag prefix matches variants and one
  // failing variant rules the pin out; with exactTag, only the exact endpoint.tag matches.
  const verifiedHosts = mode === "pinned"
    ? (hosts ?? []).filter((configured) => {
      const matched = verdicts.filter((_, i) => hostMatches(configured, candidates[i], { exactTag }));
      return matched.length > 0 && matched.every((v) => v.ok);
    })
    : [];
  // An unpinned free model can land on any host, and the account does not exclude training hosts for free models: every host must pass.
  const everyHostMustPass = mode === "unpinned" && !accountExcludesTraining;
  const ok = everyHostMustPass ? allowed.length === verdicts.length : mode === "pinned" ? verifiedHosts.length > 0 : allowed.length > 0;
  if (ok) return { ok: true, reason: "verified", authenticated: Boolean(authenticatedEndpoints), allowedHosts: allowed.map((v) => v.host), verifiedHosts, hosts: summary, evidence: allowed[0].evidence, positiveEvidence: false };
  const failing = verdicts.find((v) => !v.ok);
  const reason = verdicts.length === 1 || everyHostMustPass ? failing.reason : "no-compliant-host";
  // Positive evidence: the route failed because of what host policies say, not because something could not be read. With every host
  // required, one host with a policy finding is enough; otherwise every examined host must have one.
  const positiveEvidence = everyHostMustPass
    ? verdicts.some((v) => !v.ok && POSITIVE_HOST_REASONS.has(v.reason))
    : verdicts.every((v) => POSITIVE_HOST_REASONS.has(v.reason));
  return { ok: false, reason, authenticated: Boolean(authenticatedEndpoints), allowedHosts: allowed.map((v) => v.host), verifiedHosts: [], hosts: summary, evidence: failing.evidence, positiveEvidence };
}

function summarize(value) {
  try { return JSON.stringify(value).slice(0, 400); } catch { return null; }
}

async function fetchWithTimeout(fetchImpl, url, accept, bearerToken = "") {
  const headers = { Accept: accept, ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}) };
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return response;
}

/**
 * Fetches both documents for one route and records the result. Never throws: a failure is a recorded reason.
 * Logs one line per check (`event`, default "route_policy") with the decision, the reason, the hosts examined and the policy seen.
 */
export async function verifyRoutePolicy({
  route, model, mode = "pinned", hosts = null, requireFree = false, requireZeroRetention = false, maxRetentionDays = null, accountExcludesTraining = false,
  exactTag = false, requireOrgAccess = false, apiKey = undefined, event = "route_policy",
  fetchImpl = fetch, apiBase = "https://openrouter.ai/api/v1", siteBase = "https://openrouter.ai", log = console, now = () => Date.now(),
} = {}) {
  const resolvedApiKey = (apiKey !== undefined ? apiKey : (isRouterOrLocalApiBase(apiBase) ? routerApiKeyResolver() : ""))?.trim?.() || "";
  const authenticatedEndpoints = Boolean(resolvedApiKey);
  let result;
  if (!model || (mode === "pinned" && !(hosts ?? []).length)) {
    result = { ok: false, reason: "not-configured", authenticated: authenticatedEndpoints, allowedHosts: [], verifiedHosts: [], hosts: [], evidence: null };
  } else {
    try {
      const [endpointsResponse, pageResponse] = await Promise.all([
        fetchWithTimeout(fetchImpl, `${apiBase}/models/${model}/endpoints`, "application/json", resolvedApiKey),
        fetchWithTimeout(fetchImpl, `${siteBase}/${model}/providers`, "text/html"),
      ]);
      const endpointsJson = await endpointsResponse.json();
      const providersHtml = (await pageResponse.text()).slice(0, MAX_PAGE_BYTES);
      result = evaluateRoutePolicy({
        endpointsJson, providersHtml, model, mode, hosts, requireFree, requireZeroRetention, maxRetentionDays, accountExcludesTraining,
        exactTag, requireOrgAccess, authenticatedEndpoints,
      });
    } catch (error) {
      result = { ok: false, reason: "policy-fetch-failed", authenticated: authenticatedEndpoints, allowedHosts: [], verifiedHosts: [], hosts: [], evidence: { error: String(error?.message ?? error).slice(0, 200) } };
    }
  }
  states.set(route, {
    status: result.ok ? "verified" : "failed",
    reason: result.reason,
    model,
    hosts: hostsKey(hosts),
    exactTag: Boolean(exactTag),
    requireOrgAccess: Boolean(requireOrgAccess),
    authenticated: Boolean(result.authenticated),
    checkedAt: now(),
    evidence: result.evidence,
    allowedHosts: result.allowedHosts,
    verifiedHosts: result.ok ? (result.verifiedHosts ?? []) : [],
    positiveEvidence: Boolean(result.positiveEvidence),
  });
  const line = event === "lumen_gateway_policy"
    ? { event, approved: result.ok, reason: result.reason, provider: (hosts ?? [])[0] ?? null, verifiedHosts: result.verifiedHosts ?? [], evidence: result.evidence }
    : { event, route, approved: result.ok, reason: result.reason, positiveEvidence: Boolean(result.positiveEvidence), authenticated: Boolean(result.authenticated), model, mode, allowedHosts: result.allowedHosts, verifiedHosts: result.verifiedHosts ?? [], hosts: result.hosts, evidence: result.evidence };
  (result.ok ? log.info : log.warn).call(log, JSON.stringify(line));
  return result;
}

/** Boot: check every given route once, then hourly. Returns the first results, keyed by route. */
export async function startRouteGuards(routes, options = {}) {
  const run = () => Promise.all(routes.map((route) => verifyRoutePolicy({ ...options, ...route })));
  const results = await run();
  if (timer) clearInterval(timer);
  timer = setInterval(() => { void run(); }, GUARD_INTERVAL_MS);
  timer.unref?.();
  return Object.fromEntries(routes.map((route, i) => [route.route, results[i]]));
}

export function stopRouteGuards() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** For tests only. */
export function resetRoutePolicyStateForTests(route = null, next = null) {
  if (route === null) states.clear();
  else if (next) states.set(route, next);
  else states.delete(route);
}
