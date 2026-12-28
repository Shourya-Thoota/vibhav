import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, Download, Edit2, ExternalLink, GitBranch, Loader2, MoreHorizontal, Plug, Plus,
  Power, PowerOff, RefreshCw, Search, Trash2, Upload, X,
} from "lucide-react";
import { Banner, Menu, MenuItem, MenuSeparator } from "../ui.jsx";
import { ServiceLogo } from "./ServiceLogo.jsx";
import { Switch } from "../ui/switch.jsx";
import { Sheet } from "./Sheet.jsx";
import { ConnectorDetail } from "./ConnectorDetail.jsx";
import { SkillEditor } from "./SkillEditor.jsx";
import { SkillImport } from "./SkillImport.jsx";
import { SKILL_TEMPLATES, skillIcon, templateDraft } from "./SkillLibrary.jsx";
import { openConnectorAuthorization, pollConnectorAuthorization } from "./openConnectorAuth.js";
import { CONNECTOR_CATEGORIES, OTHER_CATEGORY, PLAIN_SERVICE_NAMES, connectorNeedsPermissions } from "./connector-directory.js";
import { PLANNED_CONNECTORS } from "./planned-connectors.js";
import {
  CATEGORY_NOTES, connectorSearchText, connectorState, displayServiceName, matchesQuery, shortDate, skillCategory, skillSearchText,
  versionLabel,
} from "./extension-labels.js";
import "./extensions.css";
import "./extensions-directory.css";

// How many cards a category shows before "Show all": two rows of three.
const CATEGORY_PREVIEW = 6;

/** Where a skill came from: the GitHub repository it was installed from, an uploaded file, or written here. */
export function skillSourceLabel(skill) {
  if (skill?.source === "github" && skill.sourceUrl) {
    const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)/.exec(skill.sourceUrl);
    return { label: match ? `${match[1]}/${match[2]}` : "GitHub", href: match ? skill.sourceUrl : null, icon: <GitBranch size={12} aria-hidden="true" /> };
  }
  if (skill?.source === "upload") return { label: "Uploaded", href: null, icon: <Upload size={12} aria-hidden="true" /> };
  return { label: "Written by you", href: null, icon: <Edit2 size={12} aria-hidden="true" /> };
}

const categoryOrder = (category) => { const at = CONNECTOR_CATEGORIES.indexOf(category); return at === -1 ? CONNECTOR_CATEGORIES.length : at; };
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const needsAttention = (connector) => ["needs_reconnect", "verification_required", "pending_auth"].includes(connector.status) || connectorNeedsPermissions(connector);

// Keep complete provider descriptions in search and in the permission sheet.
const summaries = {
  github: "Search code and review pull requests.",
  zoom: "Find scheduled meetings.",
  notion: "Find pages and add project notes.",
  slack: "Search chats and share team updates.",
  youtube: "Search videos and browse playlists.",
  web_search: "Find current sources on the web.",
  weather: "Look up local weather conditions.",
};

function summaryFor(connector) {
  return summaries[connector.id] || (connector.description || "").split(/(?<=\.)\s/, 1)[0];
}

function StateLine({ state }) {
  if (!state.label || state.label === "Not connected") return null;
  return <span className="ext-state" data-tone={state.tone}>{state.tone === "warn" ? <AlertTriangle aria-hidden="true" /> : null}{state.label}</span>;
}

function ConnectorCard({ connector, op, outcome, onOpen, onConnect }) {
  const name = displayServiceName(connector);
  const state = connectorState(connector);
  const busy = op === "connecting" || op === "waiting";
  const reconnect = ["needs_reconnect", "verification_required"].includes(connector.status) || connectorNeedsPermissions(connector);
  let action;
  if (connector.status === "configuration_required") action = <span className="ext-card__action" data-tone="warn" title={state.label}><AlertTriangle aria-hidden="true" /></span>;
  else if (busy) action = <span className="ext-card__action" role="status" title={op === "waiting" ? "Waiting for sign-in…" : "Connecting…"} aria-label={`${op === "waiting" ? "Waiting for sign-in to" : "Connecting"} ${name}`}><Loader2 className="ext-spin" aria-hidden="true" /></span>;
  // Verification required: reconnecting gives the new account an alias tied to this person, which is what verifies it
  // (account-ownership.js). It is never offered a plain Connect or Manage.
  else if (connector.status === "verification_required") action = <button type="button" className="ext-card__action" data-tone="warn" data-state={outcome === "error" ? "error" : undefined} aria-label={`Reconnect ${name} to verify it`} title={connector.blockerNotice || "Verification required: reconnect to verify"} onClick={() => onConnect(connector)}><RefreshCw aria-hidden="true" /></button>;
  else if (reconnect) action = <button type="button" className="ext-card__action" data-tone="warn" data-state={outcome === "error" ? "error" : undefined} aria-label={`Reconnect ${name}`} title={outcome === "error" ? "Reconnecting failed. Try again." : "Reconnect"} onClick={() => onConnect(connector)}><RefreshCw aria-hidden="true" /></button>;
  else if (connector.status === "connected" && !connector.enabled) action = <span className="ext-card__action" title={state.label}><PowerOff aria-hidden="true" /></span>;
  else if (connector.status === "connected") action = <span className="ext-card__action" data-tone="ok" data-state={outcome === "success" ? "success" : undefined} title={state.label}><Check aria-hidden="true" /><span className="sr-only">{state.label}</span></span>;
  // After a failed attempt the button is marked, and stays a button so it can be tried again.
  else action = <button type="button" className="ext-card__action" data-state={outcome === "error" ? "error" : undefined} aria-label={`Connect ${name}`} title={outcome === "error" ? "Connecting failed. Try again." : "Connect"} onClick={() => onConnect(connector)}><Plus aria-hidden="true" /></button>;
  return (
    <li className="ext-card" data-status={connector.status} data-connector-id={connector.id}>
      <span className="ext-logo" aria-hidden="true"><ServiceLogo serviceId={connector.id} size={28} /></span>
      <div className="ext-card__body">
        <h3 className="ext-card__name"><button type="button" className="ext-card__open" onClick={() => onOpen(connector.id)} aria-label={`${name} details`}>{name}</button></h3>
        {state.tone === "warn" || connector.status === "configuration_required" || state.label === "Turned off"
          ? <p className="ext-card__desc"><StateLine state={state} /></p>
          : <p className="ext-card__desc">{summaryFor(connector)}</p>}
      </div>
      {action}
    </li>
  );
}

/** A planned connector: listed so you know it is coming, never connectable, and never sent anything. */
function PlannedCard({ connector }) {
  return (
    <li className="ext-card ext-card--planned" data-availability="planned">
      <span className="ext-logo" aria-hidden="true"><ServiceLogo serviceId={connector.id} name={connector.name} size={28} /></span>
      <div className="ext-card__body">
        <h3 className="ext-card__name"><span>{connector.name}</span></h3>
        <p className="ext-card__desc">{connector.category}</p>
      </div>
      <span className="ext-card__tag">Planned</span>
    </li>
  );
}

function SectionHead({ id, title, note, count, expanded, onToggle }) {
  return (
    <div className="ext-section__head">
      <div>
        <h2 className="ext-section__title" id={id}>{title}</h2>
        {note && <p className="ext-section__note">{note}</p>}
      </div>
      {onToggle && (
        <button type="button" className="ext-link-btn" aria-expanded={expanded} onClick={onToggle}>
          {expanded ? "Show fewer" : `Show all ${count}`}<ChevronRight aria-hidden="true" data-open={expanded || undefined} />
        </button>
      )}
    </div>
  );
}

/**
 * Extensions: connectors and skills, each to discover or to manage once installed. One search covers names, descriptions,
 * categories and capabilities. A connector opens its details beside the page; a skill opens in the editor.
 */
// user, tier and onOpenSettings are accepted for callers that still pass them.
export function Extensions({ initialTab = "connectors", api, onBack, onUseSkill }) {
  const [kind, setKind] = useState(initialTab === "skills" ? "skills" : "connectors");
  const [view, setView] = useState(initialTab === "installed" ? "installed" : "discover");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [expanded, setExpanded] = useState(() => new Set());
  const [plannedOpen, setPlannedOpen] = useState(false);
  const [connectors, setConnectors] = useState([]);
  const [skills, setSkills] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [pendingOps, setPendingOps] = useState({});
  const [manualAuthLink, setManualAuthLink] = useState(null);
  const [waitingFor, setWaitingFor] = useState(null);
  // The last Connect's outcome for one connector: { id, result: "success" | "error" }, shown on its card's action.
  const [connectOutcome, setConnectOutcome] = useState(null);
  const [expandedSkill, setExpandedSkill] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [skillOps, setSkillOps] = useState({});
  const [skillUpdates, setSkillUpdates] = useState({});
  const [editor, setEditor] = useState({ open: false, skill: null, draft: null });
  const [importer, setImporter] = useState({ open: false, source: "file" });
  const pollAbortRef = useRef(null);
  const searchRef = useRef(null);
  const detailHeading = useId();

  const isPending = (id) => Boolean(pendingOps[id]);
  const setOpPending = (id, op) => setPendingOps((prev) => (op ? { ...prev, [id]: op } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== id))));
  const getDisplayName = (connector) => (connector ? PLAIN_SERVICE_NAMES[connector.id] || connector.name || connector.id : "");

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [connRes, skillRes] = await Promise.all([
        api("/api/connectors").catch((err) => { setError(err.message || "Couldn’t load connectors."); return { connectors: [] }; }),
        api("/api/skills").catch(() => { setError("Couldn’t load your skills. Refresh to try again."); return { skills: [] }; }),
      ]);
      setConnectors(connRes.connectors || []);
      setSkills(skillRes.skills || []);
    } catch (err) {
      setError(err.message || "Couldn’t load extensions.");
    } finally {
      setLoading(false);
    }
  }, [api]);

  // Returning from an authorization tab or deep link: never trust the query string; ask the server for the live status.
  useEffect(() => {
    (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const toolkit = params.get("toolkit") || params.get("connector");
        if (toolkit) {
          // Never trust query params alone — verify live account status through backend.
          const state = encodeURIComponent(params.get("state") || "");
          const status = await api(`/api/connectors/${encodeURIComponent(toolkit)}/status?state=${state}`).catch(() => null);
          if (status?.status === "connected") setFeedback(`${PLAIN_SERVICE_NAMES[toolkit] || toolkit} connected.`);
          window.history.replaceState({}, document.title, window.location.pathname + (params.get("page") ? `?page=${params.get("page")}` : ""));
        }
      } catch { /* the list below still loads */ }
      await loadData();
    })();
    return () => { pollAbortRef.current?.abort(); };
  }, [api, loadData]);

  useEffect(() => {
    const onFocus = () => {
      if (!waitingFor) return;
      api(`/api/connectors/${encodeURIComponent(waitingFor)}/status`).then(async (status) => {
        if (status?.status === "connected") {
          setWaitingFor(null);
          setFeedback(`${getDisplayName({ id: waitingFor })} connected.`);
          setConnectOutcome({ id: waitingFor, result: "success" });
          setOpPending(waitingFor, null);
          await loadData();
        }
      }).catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [waitingFor, api, loadData]);

  const startAuthPolling = (connectorId, displayName) => {
    pollAbortRef.current?.abort();
    const controller = new AbortController();
    pollAbortRef.current = controller;
    setWaitingFor(connectorId);
    setOpPending(connectorId, "waiting");
    setFeedback(`Waiting for you to authorize ${displayName}.`);
    pollConnectorAuthorization({
      signal: controller.signal,
      checkStatus: async () => {
        await api("/api/connectors/sync", { method: "POST" }).catch(() => {});
        return api(`/api/connectors/${encodeURIComponent(connectorId)}/status`);
      },
    }).then(async (result) => {
      if (result?.status === "connected") {
        setWaitingFor(null);
        setManualAuthLink(null);
        setFeedback(`${displayName} connected.`);
        await loadData();
      } else if (result?.status === "expired") {
        setWaitingFor(null);
        setError(`Authorization for ${displayName} expired. Try connecting again.`);
      }
      setOpPending(connectorId, null);
    });
  };

  // Connect: authorization opens in its own tab, so VibhavGPT stays as it is.
  const handleConnect = async (connector) => {
    if (isPending(connector.id)) return;
    setError(null);
    setFeedback(null);
    setManualAuthLink(null);
    setOpPending(connector.id, "connecting");
    setConnectOutcome(null);
    const displayName = getDisplayName(connector);
    try {
      const returnUrl = `${window.location.origin}/app?page=extensions&tab=connectors&toolkit=${encodeURIComponent(connector.id)}`;
      const outcome = await openConnectorAuthorization({
        initiate: () => api(`/api/connectors/${encodeURIComponent(connector.id)}/initiate`, { method: "POST", body: JSON.stringify({ callbackUrl: returnUrl }) }),
        onBlocked: (url) => {
          setManualAuthLink(url);
          setError(`Your browser blocked the sign-in window for ${displayName}. Open the authorization link instead.`);
        },
        onError: (message) => { setError(message); setConnectOutcome({ id: connector.id, result: "error" }); },
      });
      if (outcome.connected) {
        setFeedback(`${displayName} connected.`);
        setConnectOutcome({ id: connector.id, result: "success" });
        await loadData();
        setOpPending(connector.id, null);
        return;
      }
      startAuthPolling(connector.id, displayName);
    } catch (err) {
      setError(err.message || `Couldn’t connect ${displayName}.`);
      setConnectOutcome({ id: connector.id, result: "error" });
      setOpPending(connector.id, null);
    }
  };

  // Disconnect: revokes the account and removes its tools from chat.
  const handleDisconnect = async (connector) => {
    if (isPending(connector.id)) return;
    const displayName = getDisplayName(connector);
    if (!window.confirm(`Disconnect ${displayName}? Tools from this service will stop being available to your assistant.`)) return;
    setError(null);
    setFeedback(null);
    setOpPending(connector.id, "disconnecting");
    try {
      const res = await api(`/api/connectors/${encodeURIComponent(connector.id)}/disconnect`, { method: "POST" });
      if (!(res.success || res.disconnected)) throw new Error(res.error || `Couldn’t disconnect ${displayName}.`);
      setFeedback(`${displayName} disconnected.`);
      await loadData();
    } catch (err) {
      setError(err.message || `Couldn’t disconnect ${displayName}.`);
    } finally {
      setOpPending(connector.id, null);
    }
  };

  // On or off in chat: separate from the authorization, which stays.
  const handleToggleEnabled = async (connector) => {
    if (isPending(connector.id)) return;
    const displayName = getDisplayName(connector);
    const nextState = !connector.enabled;
    setError(null);
    setFeedback(null);
    setOpPending(connector.id, "toggling");
    try {
      const res = await api(`/api/connectors/${encodeURIComponent(connector.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: nextState }),
      });
      if (!(res.success && res.connector)) throw new Error(res.error || `Couldn’t update ${displayName}.`);
      setFeedback(`${displayName} turned ${nextState ? "on" : "off"} in chat.`);
      await loadData();
    } catch (err) {
      setError(err.message || `Couldn’t update ${displayName}.`);
    } finally {
      setOpPending(connector.id, null);
    }
  };

  const handleToggleTool = async (connector, tool, enabled) => {
    const { affected } = await api("/api/connectors/" + connector.id + "/tools/" + tool, { method: "PATCH", body: JSON.stringify({ enabled }) });
    setConnectors((prev) => prev.map((item) => (item.id !== connector.id ? item : {
      ...item, blockedTools: [...(item.blockedTools || []).filter((t) => !affected.includes(t)), ...(enabled ? [] : affected)],
    })));
  };

  // ---- Connectors: what each view lists --------------------------------------------------------------------------------------

  const published = useMemo(() => connectors.filter((c) => c.catalogVisible !== false), [connectors]);
  const searching = query.trim() !== "";
  const connectorMatches = useMemo(
    () => published.filter((c) => (category === "all" || (c.category || OTHER_CATEGORY) === category) && matchesQuery(connectorSearchText(c), query)),
    [published, query, category],
  );
  const plannedMatches = useMemo(
    () => PLANNED_CONNECTORS.filter((c) => (category === "all" || c.category === category) && matchesQuery([c.name, c.id, c.category].join(" ").toLowerCase(), query)),
    [query, category],
  );
  const byCategory = useMemo(() => {
    const groups = new Map();
    for (const connector of [...connectorMatches].sort((a, b) => categoryOrder(a.category) - categoryOrder(b.category))) {
      const title = connector.category || OTHER_CATEGORY;
      if (!groups.has(title)) groups.set(title, []);
      groups.get(title).push(connector);
    }
    return [...groups].map(([title, items]) => ({ title, items }));
  }, [connectorMatches]);
  const plannedByCategory = useMemo(() => {
    const groups = new Map();
    for (const connector of [...plannedMatches].sort((a, b) => categoryOrder(a.category) - categoryOrder(b.category))) {
      if (!groups.has(connector.category)) groups.set(connector.category, []);
      groups.get(connector.category).push(connector);
    }
    return [...groups].map(([title, items]) => ({ title, items }));
  }, [plannedMatches]);
  const installedConnectors = useMemo(() => connectorMatches.filter((c) => c.status === "connected" || needsAttention(c)), [connectorMatches]);
  const installedCount = published.filter((c) => c.status === "connected" || needsAttention(c)).length;
  const connectorCategories = useMemo(() => {
    const source = view === "installed" ? published.filter((c) => c.status === "connected" || needsAttention(c)) : [...published, ...PLANNED_CONNECTORS];
    return [...new Set(source.map((c) => c.category || OTHER_CATEGORY))].sort((a, b) => categoryOrder(a) - categoryOrder(b));
  }, [published, view]);

  // ---- Skills ----------------------------------------------------------------------------------------------------------------

  const skillMatches = useMemo(
    () => skills.filter((s) => (category === "all" || skillCategory(s) === category) && matchesQuery(skillSearchText(s), query)),
    [skills, query, category],
  );
  const templateMatches = useMemo(
    () => SKILL_TEMPLATES.filter((t) => (category === "all" || t.category === category) && matchesQuery([t.name, t.description, t.category, t.triggers, ...t.capabilities].join(" ").toLowerCase(), query)),
    [query, category],
  );
  const skillCategories = useMemo(() => [...new Set(view === "installed" ? skills.map(skillCategory) : SKILL_TEMPLATES.map((t) => t.category))].sort(), [skills, view]);

  // The other half of the unified search: what the query finds on the other tab.
  const otherMatches = !searching ? 0 : kind === "connectors"
    ? skills.filter((s) => matchesQuery(skillSearchText(s), query)).length + SKILL_TEMPLATES.filter((t) => matchesQuery([t.name, t.description, t.category, t.triggers].join(" ").toLowerCase(), query)).length
    : published.filter((c) => matchesQuery(connectorSearchText(c), query)).length;

  const categories = kind === "connectors" ? connectorCategories : skillCategories;
  useEffect(() => { if (category !== "all" && !categories.includes(category)) setCategory("all"); }, [categories, category]);

  // ---- Skill actions ---------------------------------------------------------------------------------------------------------

  const markSkillUpdate = (id, value) => setSkillUpdates((prev) => ({ ...prev, [id]: value }));
  const handleCheckSkillUpdate = async (skill) => {
    markSkillUpdate(skill.id, { state: "checking" });
    try {
      const res = await api(`/api/skills/${skill.id}/check-update`, { method: "POST" });
      markSkillUpdate(skill.id, { state: res.updateAvailable ? "available" : "current", latestSha: res.latestSha });
    } catch (err) {
      markSkillUpdate(skill.id, { state: "error", message: err.message || "Couldn’t check for an update." });
    }
  };
  const handleApplySkillUpdate = async (skill) => {
    markSkillUpdate(skill.id, { state: "updating" });
    try {
      const res = await api(`/api/skills/${skill.id}/update`, { method: "POST", body: JSON.stringify({ sha: skillUpdates[skill.id].latestSha }) });
      markSkillUpdate(skill.id, { state: "current", latestSha: res.skill?.sourceSha });
      setFeedback(res.changed ? `“${skill.name}” updated.` : `“${skill.name}” was already up to date.`);
      await loadData();
    } catch (err) {
      markSkillUpdate(skill.id, { state: "error", message: err.message || "Couldn’t update this skill." });
    }
  };
  async function exportSkill(skill) {
    try {
      const response = await fetch("/api/skills/" + skill.id + "/export", { credentials: "same-origin" });
      if (!response.ok || !response.headers.get("content-type")?.includes("zip")) throw new Error();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = (skill.name.replace(/[^a-z0-9_-]/gi, "-") || "skill") + ".zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch { setError("Couldn’t export this skill. Check its reference files and try again."); }
  }
  const handleDeleteSkill = async (skill) => {
    if (!window.confirm(`Delete “${skill.name}”? This can’t be undone.`)) return;
    setSkillOps((prev) => ({ ...prev, [skill.id]: "deleting" }));
    try {
      await api(`/api/skills/${skill.id}`, { method: "DELETE" });
      setFeedback(`“${skill.name}” deleted.`);
      await loadData();
    } catch (err) {
      setError(err.message || "Couldn’t delete this skill.");
    } finally {
      setSkillOps((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== skill.id)));
    }
  };
  const handleToggleSkill = async (skill) => {
    setSkillOps((prev) => ({ ...prev, [skill.id]: "toggling" }));
    try {
      await api(`/api/skills/${skill.id}`, { method: "PUT", body: JSON.stringify({ enabled: !skill.enabled }) });
      await loadData();
    } catch (err) {
      setError(err.message || "Couldn’t change this skill.");
    } finally {
      setSkillOps((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== skill.id)));
    }
  };
  const useInChat = (skill) => {
    if (!skill?.id) return;
    if (typeof onUseSkill === "function") { onUseSkill({ id: skill.id, name: skill.name, enabled: skill.enabled !== false }); return; }
    setFeedback(`“${skill.name}” is ready. In chat, type / to attach it.`);
  };
  // The editor opens on the full skill (with its history and reference text), which the list does not carry.
  const openSkill = async (summary) => {
    setError(null);
    try {
      const { skill } = await api("/api/skills/" + summary.id);
      setEditor({ open: true, skill, draft: null });
    } catch (err) {
      setError(err.message || "Couldn’t open this skill.");
    }
  };
  const newSkill = (draft = null) => {
    const name = draft && skills.some((s) => s.name === draft.name) ? `${draft.name} copy` : draft?.name;
    setEditor({ open: true, skill: null, draft: draft ? { ...draft, name } : null });
  };
  const saveSkill = async (body) => {
    if (editor.skill) {
      await api(`/api/skills/${editor.skill.id}`, { method: "PUT", body: JSON.stringify(body) });
      setFeedback(`“${body.name}” saved.`);
    } else {
      await api("/api/skills", { method: "POST", body: JSON.stringify({ requiredConnectors: [], ...body }) });
      setFeedback(`“${body.name}” created.`);
      setKind("skills");
      setView("installed");
      setQuery("");
      setCategory("all");
    }
    setEditor({ open: false, skill: null, draft: null });
    await loadData();
  };
  const closeEditor = useCallback(() => setEditor({ open: false, skill: null, draft: null }), []);
  const closeImporter = useCallback(() => setImporter((current) => ({ ...current, open: false })), []);
  const imported = async (message) => {
    setFeedback(message);
    setImporter((current) => ({ ...current, open: false }));
    setKind("skills");
    setView("installed");
    setQuery("");
    setCategory("all");
    await loadData();
  };

  // ---- Navigation ------------------------------------------------------------------------------------------------------------

  const switchKind = (next) => { setKind(next); setCategory("all"); setExpanded(new Set()); };
  const onKindKey = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "connectors" : event.key === "End" ? "skills" : kind === "connectors" ? "skills" : "connectors";
    // currentTarget is cleared once the event finishes, so keep the tab list for the next frame.
    const list = event.currentTarget;
    switchKind(next);
    requestAnimationFrame(() => list.querySelector(`#ext-tab-${next}`)?.focus());
  };
  const detail = detailId ? published.find((c) => c.id === detailId) : null;
  const clearSearch = () => { setQuery(""); setCategory("all"); };

  const connectorGrid = (items) => (
    <ul className="ext-grid" role="list">
      {items.map((connector) => <ConnectorCard key={connector.id} connector={connector} op={pendingOps[connector.id]} outcome={connectOutcome?.id === connector.id ? connectOutcome.result : undefined} onOpen={setDetailId} onConnect={handleConnect} />)}
    </ul>
  );
  const plannedSection = (always) => plannedMatches.length > 0 && (
    <section className="ext-section ext-section--planned" aria-labelledby="ext-planned">
      <SectionHead id="ext-planned" title="Planned" note={`${plannedMatches.length} ${plannedMatches.length === 1 ? "service" : "services"} we plan to support. They can’t be connected yet, and nothing is sent to them.`}
        count={plannedMatches.length} expanded={always || plannedOpen} onToggle={always ? null : () => setPlannedOpen((open) => !open)} />
      {(always || plannedOpen) && plannedByCategory.map((group) => (
        <div className="ext-subsection" key={group.title}>
          <h3 className="ext-subsection__title">{group.title}</h3>
          <ul className="ext-grid ext-grid--compact" role="list">{group.items.map((c) => <PlannedCard key={c.id} connector={c} />)}</ul>
        </div>
      ))}
    </section>
  );

  const emptyState = (title, body, actions = null) => (
    <div className="ext-empty" role="status">
      <p className="ext-empty__title">{title}</p>
      {body && <p className="ext-empty__body">{body}</p>}
      {actions && <div className="ext-row__actions">{actions}</div>}
    </div>
  );
  const loadingState = <p className="ext-loading" role="status"><Loader2 className="ext-spin" aria-hidden="true" />Loading…</p>;

  let content;
  if (loading && !connectors.length && !skills.length) {
    content = loadingState;
  } else if (kind === "connectors" && view === "discover") {
    content = (
      <>
        {!connectorMatches.length && !plannedMatches.length && emptyState(
          published.length ? "Nothing matches" : "No connectors to show",
          published.length ? (searching ? `No connector matches “${query.trim()}”.` : "Nothing in this category.") : "The connector directory didn’t load. Refresh to try again.",
          published.length ? <button type="button" className="ext-btn" onClick={clearSearch}>Clear search</button> : <button type="button" className="ext-btn" onClick={loadData}>Refresh</button>,
        )}
        {(searching || category !== "all") ? (
          <>
            {connectorMatches.length > 0 && (
              <section className="ext-section" aria-labelledby="ext-results">
                <SectionHead id="ext-results" title={category !== "all" && !searching ? category : `${connectorMatches.length} ${connectorMatches.length === 1 ? "connector" : "connectors"}`}
                  note={category !== "all" && !searching ? CATEGORY_NOTES[category] : null} />
                {connectorGrid(connectorMatches)}
              </section>
            )}
            {plannedSection(searching || category !== "all")}
          </>
        ) : (
          <>
            {byCategory.map((group) => {
              const open = expanded.has(group.title);
              const more = group.items.length > CATEGORY_PREVIEW;
              const id = `ext-cat-${slug(group.title)}`;
              return (
                <section className="ext-section" key={group.title} aria-labelledby={id}>
                  <SectionHead id={id} title={group.title} note={CATEGORY_NOTES[group.title]} count={group.items.length} expanded={open}
                    onToggle={more ? () => setExpanded((current) => { const next = new Set(current); if (next.has(group.title)) next.delete(group.title); else next.add(group.title); return next; }) : null} />
                  {connectorGrid(open ? group.items : group.items.slice(0, CATEGORY_PREVIEW))}
                </section>
              );
            })}
            {plannedSection(false)}
          </>
        )}
      </>
    );
  } else if (kind === "connectors") {
    const attention = installedConnectors.filter(needsAttention);
    const ok = installedConnectors.filter((c) => !needsAttention(c));
    const row = (connector) => {
      const name = getDisplayName(connector);
      const state = connectorState(connector);
      return (
        <li key={connector.id} className="ext-item" data-connector-id={connector.id}>
          <span className="ext-logo" aria-hidden="true"><ServiceLogo serviceId={connector.id} size={24} /></span>
          <div className="ext-item__body">
            <p className="ext-item__name"><button type="button" className="ext-item__open" onClick={() => setDetailId(connector.id)} aria-label={`${name} details`}>{name}</button></p>
            <p className="ext-item__desc">{state.tone === "ok" && connector.enabled !== false
              ? summaryFor(connector)
              : <StateLine state={state} />}</p>
          </div>
          <div className="ext-item__actions">
            {connector.status === "verification_required" ? (
              // Reconnecting gives the new account an alias tied to this person, which is what verifies it (account-ownership.js).
              <button type="button" className="ext-btn" onClick={() => handleConnect(connector)} disabled={isPending(connector.id)} aria-busy={pendingOps[connector.id] === "connecting" || pendingOps[connector.id] === "waiting" || undefined}
                title={connector.blockerNotice || "Reconnect to verify"} aria-label={`Reconnect ${name} to verify it`}>
                {pendingOps[connector.id] ? <Loader2 className="ext-spin" aria-hidden="true" /> : <RefreshCw className="ext-reconnect-icon" aria-hidden="true" />}<span>Reconnect to verify</span>
              </button>
            ) : needsAttention(connector) && connector.status !== "pending_auth" && (
              <button type="button" className="ext-btn" onClick={() => handleConnect(connector)} disabled={isPending(connector.id)} aria-busy={pendingOps[connector.id] === "connecting" || undefined} title={`Reconnect ${name}`} aria-label={`Reconnect ${name}`}>
                {pendingOps[connector.id] === "connecting" ? <Loader2 className="ext-spin" aria-hidden="true" /> : <RefreshCw className="ext-reconnect-icon" aria-hidden="true" />}<span>Reconnect</span>
              </button>
            )}
            {connector.status !== "needs_reconnect" && !connectorNeedsPermissions(connector) && connector.status !== "verification_required" && <button type="button" className="ext-icon-btn" aria-label={`Manage ${name}`} onClick={() => setDetailId(connector.id)}><ChevronRight aria-hidden="true" /></button>}
          </div>
        </li>
      );
    };
    content = !installedConnectors.length ? emptyState(
      searching || category !== "all" ? "Nothing matches" : "No connected apps yet",
      searching || category !== "all" ? "No connected app matches this search." : "Connect an app to let VibhavOS search and read it, and act on it with your approval.",
      searching || category !== "all" ? <button type="button" className="ext-btn" onClick={clearSearch}>Clear search</button> : <button type="button" className="ext-btn" onClick={() => setView("discover")}>Browse connectors</button>,
    ) : (
      <>
        {attention.length > 0 && (
          <section className="ext-section" aria-labelledby="ext-attention">
            <SectionHead id="ext-attention" title="Needs attention" />
            <ul className="ext-list" role="list">{attention.map(row)}</ul>
          </section>
        )}
        {ok.length > 0 && (
          <section className="ext-section" aria-labelledby="ext-connected">
            <SectionHead id="ext-connected" title="Connected" />
            <ul className="ext-list" role="list">{ok.map(row)}</ul>
          </section>
        )}
      </>
    );
  } else if (view === "discover") {
    content = !templateMatches.length ? emptyState("Nothing matches", `No template matches “${query.trim()}”.`, <button type="button" className="ext-btn" onClick={clearSearch}>Clear search</button>) : (
      <section className="ext-section" aria-labelledby="ext-templates">
        <SectionHead id="ext-templates" title="Templates" />
        <ul className="ext-grid" role="list">
          {templateMatches.map((template) => {
            const Icon = template.icon;
            const added = skills.some((s) => s.name === template.name);
            return (
              <li key={template.name} className="ext-card ext-card--skill">
                <span className="ext-logo ext-logo--icon" aria-hidden="true"><Icon /></span>
                <div className="ext-card__body">
                  <h3 className="ext-card__name"><button type="button" className="ext-card__open" onClick={() => newSkill(templateDraft(template))} aria-label={added ? `Customize a copy of ${template.name}` : `Review ${template.name}`}>{template.name}</button></h3>
                  <p className="ext-card__desc">{template.description}</p>
                </div>
                {added
                  ? <span className="ext-card__action" data-tone="ok" title="In your library"><Check aria-hidden="true" /><span className="sr-only">In your library</span></span>
                  : <span className="ext-card__action" aria-hidden="true"><Plus /></span>}
              </li>
            );
          })}
        </ul>
        <p className="ext-section__foot"><button type="button" className="ext-link-btn" onClick={() => setImporter({ open: true, source: "github" })}>Import from GitHub</button></p>
      </section>
    );
  } else {
    content = error && !skills.length ? emptyState("Skills didn’t load", error, <button type="button" className="ext-btn" onClick={loadData}>Retry</button>)
      : !skills.length ? (
        <div className="ext-empty" role="status" data-empty="skills">
          <p className="ext-empty__title">No skills yet</p>
          <div className="ext-empty__body">
            <p>A skill is a set of instructions you save once, such as how you want a weekly update written.</p>
            <p>In chat, type @ or / and pick a skill. Its instructions are added to the assistant&rsquo;s guidance for that reply.</p>
            <p>If you pick none, an enabled skill is used only when your message matches what it is for. Turn a skill off to stop that.</p>
          </div>
          <div className="ext-row__actions">
            <button type="button" className="ext-btn" onClick={() => setView("discover")}>Browse templates</button>
            <button type="button" className="ext-btn ext-btn--quiet" onClick={() => newSkill()}>Create skill</button>
          </div>
        </div>
      )
      : !skillMatches.length ? emptyState("Nothing matches", `No skill matches “${query.trim()}”.`, <button type="button" className="ext-btn" onClick={clearSearch}>Clear search</button>)
      : (
        <section className="ext-section" aria-label="Your skills">
          <ul className="ext-list" role="list">
            {skillMatches.map((skill) => {
              const enabled = skill.enabled !== false;
              const busy = Boolean(skillOps[skill.id]);
              const update = skillUpdates[skill.id];
              const source = skillSourceLabel(skill);
              const Icon = skillIcon(skill);
              const showDetails = expandedSkill === skill.id;
              const panelId = `skill-details-${skill.id}`;
              const auto = skill.settings?.automatic !== false;
              return (
                <li key={skill.id} className="ext-item ext-item--skill" data-enabled={enabled} data-source={skill.source || "manual"}>
                  <span className="ext-logo ext-logo--icon" aria-hidden="true"><Icon /></span>
                  <div className="ext-item__body">
                    <p className="ext-item__name">
                      <button type="button" className="ext-item__open" onClick={() => setExpandedSkill(showDetails ? null : skill.id)}
                        aria-label={`${skill.name} details`} aria-expanded={showDetails} aria-controls={panelId}>{skill.name}</button>
                      {!enabled && <span className="ext-state" data-tone="off">Off</span>}
                    </p>
                    {skill.description ? <p className="ext-item__desc">{skill.description}</p> : null}
                  </div>
                  <div className="ext-item__actions">
                    <Menu
                      label={`Actions for ${skill.name}`}
                      align="end"
                      trigger={({ ref, open, toggle }) => (
                        <button ref={ref} type="button" className="ext-icon-btn" aria-haspopup="menu" aria-expanded={open} aria-busy={busy || undefined} disabled={busy} aria-label={`More actions for ${skill.name}`} onClick={toggle}>
                          {busy ? <Loader2 className="ext-spin" aria-hidden="true" /> : <MoreHorizontal aria-hidden="true" />}
                        </button>
                      )}
                    >
                      <MenuItem icon={<Plug />} disabled={!enabled} onSelect={() => useInChat(skill)}>Use in chat</MenuItem>
                      <MenuItem icon={<Edit2 />} onSelect={() => openSkill(skill)}>Edit</MenuItem>
                      {skill.source === "github" && <MenuItem icon={<RefreshCw />} disabled={update?.state === "checking"} onSelect={() => { setExpandedSkill(skill.id); handleCheckSkillUpdate(skill); }}>Check for update</MenuItem>}
                      <MenuItem icon={<Download />} onSelect={() => exportSkill(skill)}>Export ZIP</MenuItem>
                      <MenuItem icon={enabled ? <PowerOff /> : <Power />} onSelect={() => handleToggleSkill(skill)}>{enabled ? "Turn off" : "Turn on"}</MenuItem>
                      <MenuSeparator />
                      <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => handleDeleteSkill(skill)}>Delete</MenuItem>
                    </Menu>
                  </div>
                  <div className="ext-skill-details" id={panelId} hidden={!showDetails}>
                    <dl className="ext-item__meta ext-skill-details__meta">
                      {skill.version && <div><dt>Version</dt><dd className="ext-item__version">{versionLabel(skill.version)}</dd></div>}
                      <div><dt>Category</dt><dd>{skillCategory(skill)}</dd></div>
                      <div><dt>Source</dt><dd>{source.href ? <a href={source.href} target="_blank" rel="noopener noreferrer" className="ext-item__link">{source.icon}{source.label}<ExternalLink aria-hidden="true" /></a> : <>{source.icon}{source.label}</>}</dd></div>
                      <div><dt>Use</dt><dd>{auto ? "Automatic" : "Manual, with /"}</dd></div>
                      <div><dt>Last used</dt><dd>{skill.lastUsedAt ? shortDate(skill.lastUsedAt) : "Not used yet"}</dd></div>
                      {skill.resources?.length ? <div><dt>References</dt><dd>{skill.resources.length === 1 ? "1 reference file" : `${skill.resources.length} reference files`}</dd></div> : null}
                      {skill.imageStyle ? <div><dt>Picture style</dt><dd>{skill.imageStyle}</dd></div> : null}
                      {skill.source === "github" && skill.sourceSha ? (
                        <div><dt>Source commit</dt><dd title={[skill.sourcePath, skill.sourceRef && `Branch ${skill.sourceRef}`].filter(Boolean).join(" · ") || undefined}>{skill.sourceSha.slice(0, 7)}</dd></div>
                      ) : null}
                    </dl>
                    {skill.requiredConnectors?.length ? (
                      /* A skill never connects anything: it names a connector only as a condition. */
                      <p className="ext-item__note" data-tone="info">Works with {skill.requiredConnectors.map((id) => PLAIN_SERVICE_NAMES[id] || id).join(", ")} if you connect it</p>
                    ) : null}
                    {skill.triggers?.length ? (
                      <div className="ext-item__triggers ext-skill-details__triggers"><h3>{auto ? "Used when" : "Keywords"}</h3><p>{skill.triggers.slice(0, 6).join(", ")}{skill.triggers.length > 6 ? ` +${skill.triggers.length - 6}` : ""}</p></div>
                    ) : null}
                    {skill.source === "github" && update?.state && !["checking", "updating"].includes(update.state) && (
                      <p className="ext-item__note" data-tone={update.state === "error" ? "error" : update.state === "available" ? "warn" : "ok"} role="status">
                        {update.state === "available" ? "A newer version is available." : update.state === "current" ? "Up to date." : update.message}
                      </p>
                    )}
                    <div className="ext-row__actions">
                      <button type="button" className="ext-btn ext-btn--quiet" onClick={() => openSkill(skill)} aria-label={`Edit ${skill.name}`}><Edit2 aria-hidden="true" />Edit</button>
                      {skill.source === "github" && (update?.state === "available" || update?.state === "updating") && (
                        <button type="button" className="ext-btn ext-btn--quiet" onClick={() => handleApplySkillUpdate(skill)} disabled={update.state === "updating"} aria-busy={update.state === "updating" || undefined} aria-label={`Update ${skill.name}`}>
                          {update.state === "updating" ? <Loader2 className="ext-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}<span>Update</span>
                        </button>
                      )}
                      <Switch checked={enabled} disabled={busy} onChange={() => handleToggleSkill(skill)} ariaLabel={`${skill.name} on`} text={enabled ? "On" : "Off"} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      );
  }

  const placeholder = kind === "connectors" ? (view === "installed" ? "Search connected apps" : "Search connectors") : (view === "installed" ? "Search your skills" : "Search templates");

  return (
    <main className="page page--wide extensions-page">
      <header className="ext-head">
        {onBack && (
          <button type="button" className="ext-icon-btn extensions-back" onClick={onBack} aria-label="Back to chat" title="Back to chat">
            <ChevronLeft aria-hidden="true" />
          </button>
        )}
        <h1 className="sr-only">Extensions</h1>
        <label className="ext-search">
          <Search aria-hidden="true" />
          <input ref={searchRef} type="search" value={query} placeholder={placeholder} aria-label={kind === "connectors" ? "Search connectors" : "Search skills"} aria-controls="ext-panel"
            onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); } }} />
          {query && <button type="button" className="ext-search__clear" aria-label="Clear search" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><X aria-hidden="true" /></button>}
        </label>
        <div className="ext-head__actions">
          <button type="button" className="ext-icon-btn" onClick={loadData} disabled={loading} aria-busy={loading || undefined} aria-label="Refresh" title="Refresh">
            <RefreshCw className={loading ? "ext-spin" : undefined} aria-hidden="true" />
          </button>
          <Menu
            label="Add custom"
            align="end"
            trigger={({ ref, open, toggle }) => (
              <button ref={ref} type="button" className="ext-btn ext-btn--primary" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
                <Plus aria-hidden="true" /><span>Add custom</span><ChevronDown className="ext-btn__chevron" aria-hidden="true" />
              </button>
            )}
          >
            <MenuItem icon={<Edit2 />} description="Write instructions from scratch" onSelect={() => newSkill()}>Create skill</MenuItem>
            <MenuItem icon={<Upload />} description="A SKILL.md or a .zip package" onSelect={() => setImporter({ open: true, source: "file" })}>Import skill file</MenuItem>
            <MenuItem icon={<GitBranch />} description="From a public repository" onSelect={() => setImporter({ open: true, source: "github" })}>Import from GitHub</MenuItem>
          </Menu>
        </div>
      </header>

      {feedback && <Banner tone="success" onDismiss={() => setFeedback(null)}>{feedback}</Banner>}
      {error && (connectors.length > 0 || skills.length > 0) && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {manualAuthLink && (
        <Banner tone="info" icon={Plug} title="Authorization needs a separate tab." help="Your browser blocked the sign-in window. Open the authorization link, sign in there, then come back to finish connecting."
          action={<a className="btn btn--secondary" href={manualAuthLink} target="_blank" rel="noopener noreferrer">Open authorization</a>} />
      )}

      <div className="ext-nav">
        <div className="ext-toolbar">
          <div className="extensions-tabs" role="tablist" aria-label="Extension type" onKeyDown={onKindKey}>
            {[["connectors", "Connectors"], ["skills", "Skills"]].map(([id, label]) => (
              <button key={id} type="button" role="tab" id={`ext-tab-${id}`} aria-controls="ext-panel" aria-selected={kind === id} tabIndex={kind === id ? 0 : -1}
                className={`extensions-tabs__tab${kind === id ? " extensions-tabs__tab--active" : ""}`} onClick={() => switchKind(id)}>{label}</button>
            ))}
          </div>
          <div className="ext-seg" role="group" aria-label="Show">
            <button type="button" aria-pressed={view === "discover"} onClick={() => { setView("discover"); setCategory("all"); }}>Discover</button>
            <button type="button" aria-pressed={view === "installed"} onClick={() => { setView("installed"); setCategory("all"); }}>
              {kind === "connectors" ? "Connected" : "Installed"}{(kind === "connectors" ? installedCount : skills.length) > 0 && <span className="ext-seg__count">{kind === "connectors" ? installedCount : skills.length}</span>}
            </button>
          </div>
          {categories.length > 1 && (
            <div className="ext-select">
              <select className="ext-select__control" aria-label="Category" value={category} onChange={(event) => setCategory(event.target.value)} data-state={category !== "all" ? "success" : undefined}>
                <option value="all">All categories</option>
                {categories.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              <ChevronDown className="ext-select__chevron" aria-hidden="true" />
            </div>
          )}
        </div>
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {kind === "connectors"
          ? `${view === "installed" ? installedConnectors.length : connectorMatches.length} connectors${searching ? ` match “${query.trim()}”` : ""}`
          : `${view === "installed" ? skillMatches.length : templateMatches.length} ${view === "installed" ? "skills" : "templates"}${searching ? ` match “${query.trim()}”` : ""}`}
      </p>
      {otherMatches > 0 && (
        <p className="ext-crossref">
          {otherMatches} {kind === "connectors" ? (otherMatches === 1 ? "skill" : "skills") : (otherMatches === 1 ? "connector" : "connectors")} also match “{query.trim()}”.
          <button type="button" className="ext-link-btn" onClick={() => switchKind(kind === "connectors" ? "skills" : "connectors")}>Show {kind === "connectors" ? "skills" : "connectors"}</button>
        </p>
      )}

      <div id="ext-panel" role="tabpanel" aria-labelledby={`ext-tab-${kind}`} className={`ext-panel${kind === "skills" ? " skills-library" : ""}`} data-kind={kind} data-view={view}>
        {content}
      </div>

      <Sheet open={Boolean(detail)} onClose={() => setDetailId(null)} labelledBy={detailHeading} variant="side">
        {detail && (
          <ConnectorDetail
            connector={detail}
            op={pendingOps[detail.id]}
            headingId={detailHeading}
            onClose={() => setDetailId(null)}
            onConnect={handleConnect}
            onDisconnect={async (connector) => { await handleDisconnect(connector); }}
            onToggleEnabled={handleToggleEnabled}
            onToggleTool={(tool, enabled) => handleToggleTool(detail, tool, enabled)}
          />
        )}
      </Sheet>
      <SkillEditor open={editor.open} skill={editor.skill} draft={editor.draft} api={api} onClose={closeEditor} onSave={saveSkill} />
      <SkillImport open={importer.open} initialSource={importer.source} api={api} onClose={closeImporter} onImported={imported} />
    </main>
  );
}

export default Extensions;
