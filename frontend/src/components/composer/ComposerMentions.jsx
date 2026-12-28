import { BookOpen, X } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { ServiceLogo } from "../extensions/ServiceLogo.jsx";
import { PLAIN_SERVICE_NAMES } from "../extensions/connector-directory.js";
import { connectorState } from "../extensions/extension-labels.js";

export const PLAIN_CONNECTOR_NAMES = PLAIN_SERVICE_NAMES;

export function connectorDisplayName(connector) {
  if (!connector) return "";
  return PLAIN_CONNECTOR_NAMES[connector.id] || connector.name || connector.id;
}

export { detectMentionTrigger } from "../../composer-mentions.js";

// The same words as Extensions, from the same place, so a state reads the same everywhere.
function connectorStatusLabel(connector) {
  const { label } = connectorState(connector);
  return label === "Turned off" ? "Turned off in chat" : label;
}

/** 0: connected and on, 1: connected but turned off in chat, 2: not connected. Ready ones come first. */
const connectorRank = (c) => (c.status !== "connected" ? 2 : c.enabled === false ? 1 : 0);

export function filterConnectorsForPicker(connectors, query, selectedIds) {
  const q = query.trim().toLowerCase();
  return connectors
    .filter((c) => c.catalogVisible !== false)
    .filter((c) => !selectedIds.has(c.id))
    .filter((c) => {
      if (!q) return true;
      const name = connectorDisplayName(c).toLowerCase();
      return name.includes(q) || c.id.toLowerCase().includes(q);
    })
    .sort((a, b) => connectorRank(a) - connectorRank(b) || connectorDisplayName(a).localeCompare(connectorDisplayName(b)));
}

export function filterSkillsForPicker(skills, query, selectedIds) {
  const q = query.trim().toLowerCase();
  return skills
    .filter((s) => s.enabled !== false && !selectedIds.has(s.id))
    .filter((s) => {
      if (!q) return true;
      return [s.name, s.description, ...(s.triggers || [])].join(" ").toLowerCase().includes(q);
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What "@" offers: the connected apps, then the person's enabled skills, then the apps not connected yet. Each item carries _kind
 * so a pick does the right thing: a connector goes into the sentence as a mention; a skill is added to this message's skills (it
 * is guidance, never a connector). The list is the order of the keyboard's arrows, so App.jsx and the menu share it.
 */
export function filterMentionItemsForPicker(connectors, skills, query, selectedConnectorIds, selectedSkillIds) {
  const apps = filterConnectorsForPicker(connectors, query, selectedConnectorIds).map((item) => ({ ...item, _kind: "connector" }));
  return [
    ...apps.filter((item) => item.status === "connected"),
    ...filterSkillsForPicker(skills.filter((skill) => skill.enabled !== false), query, selectedSkillIds).map((item) => ({ ...item, _kind: "skill" })),
    ...apps.filter((item) => item.status !== "connected"),
  ];
}

const groupOf = (item) => (item._kind === "skill" ? "skills" : item.status === "connected" ? "connected" : "available");
const GROUP_LABELS = { connected: "Connected apps", skills: "Skills", available: "Apps to connect" };

function connectorPickerMeta(item) {
  const status = connectorStatusLabel(item);
  if (item.status === "connected" && (item.enabled === false || status !== "Connected")) return status;
  if (item.status !== "connected") return status === "Not connected" ? "" : status;
  const description = String(item.description || "").replace(/\s+/g, " ").trim();
  const firstSentence = /^(.+?[.!?])(?:\s|$)/.exec(description)?.[1] || description;
  return firstSentence.slice(0, 110);
}

export function ComposerMentionsPopover({
  kind,
  query,
  connectors = [],
  skills = [],
  selectedConnectorIds = new Set(),
  selectedSkillIds = new Set(),
  highlightIndex = 0,
  onHighlight,
  onSelectConnector,
  onSelectSkill,
  onConnectConnector,
  onClose,
  loading = false,
}) {
  const listRef = useRef(null);

  const items = useMemo(() => {
    if (kind === "connector") {
      return filterMentionItemsForPicker(connectors, skills, query, selectedConnectorIds, selectedSkillIds);
    }
    if (kind === "skill") {
      return filterSkillsForPicker(skills, query, selectedSkillIds).map((item) => ({ ...item, _kind: "skill" }));
    }
    return [];
  }, [kind, query, connectors, skills, selectedConnectorIds, selectedSkillIds]);

  useEffect(() => {
    const list = listRef.current?.querySelector("[role='listbox']");
    const node = list?.querySelector("[data-active='true']");
    if (!node) return;
    const viewport = list.getBoundingClientRect();
    const row = node.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop -= viewport.top - row.top;
    else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
  }, [highlightIndex, items.length]);

  const safeHighlight = items.length ? Math.min(highlightIndex, items.length - 1) : 0;

  const hasSkills = items.some((item) => item._kind === "skill");
  // The list keeps its name ("Connectors" for @, "Skills" for /); the heading says when @ also lists skills.
  const title = kind === "connector" ? "Connectors" : "Skills";
  const heading = kind === "connector" ? (hasSkills ? "Choose an app or skill" : "Choose an app") : "Choose a skill";
  const emptyLabel = kind === "connector" ? "No matching connectors" : "No matching skills";

  return (
    <div className="composer-mentions-popover" ref={listRef}>
      <div className="composer-mentions-popover__head">
        <span className="sr-only">{heading}</span>
        <button type="button" className="composer-mentions-popover__close" onClick={onClose} aria-label="Close picker">
          <X aria-hidden="true" />
        </button>
      </div>
      {loading ? (
        <p className="composer-mentions-popover__empty" role="status">Loading…</p>
      ) : items.length === 0 ? (
        <p className="composer-mentions-popover__empty" role="status">{emptyLabel}</p>
      ) : (
        <ul className="composer-mentions-popover__list" role="listbox" id="composer-choices" aria-label={title}>
          {items.map((item, index) => {
            const active = index === safeHighlight;
            // In the @ list each group (connected apps, skills, apps not connected) has its own heading.
            const group = groupOf(item);
            const heading = kind === "connector" && (index === 0 || groupOf(items[index - 1]) !== group)
              ? <li key={`heading-${group}`} role="presentation" className="composer-mentions-popover__group">{GROUP_LABELS[group]}</li>
              : null;
            if (item._kind === "connector") {
              const disconnected = item.status !== "connected";
              const reconnect = item.status === "needs_reconnect" || item.status === "verification_required";
              return [heading, (
                <li key={item.id} role="presentation">
                  <button
                    type="button"
                    role="option" id={"composer-choice-" + index} tabIndex={-1}
                    aria-selected={active}
                    data-active={active || undefined}
                    className="composer-mentions-popover__row"
                    onMouseEnter={() => onHighlight?.(index)}
                    onClick={() => {
                      if (disconnected) onConnectConnector?.(item);
                      else onSelectConnector?.(item);
                    }}
                  >
                    <ServiceLogo serviceId={item.id} size={22} className="composer-mentions-popover__logo" />
                    <span className="composer-mentions-popover__text">
                      <span className="composer-mentions-popover__name">{connectorDisplayName(item)}</span>
                      {connectorPickerMeta(item) && <span className="composer-mentions-popover__meta">{connectorPickerMeta(item)}</span>}
                    </span>
                    {disconnected ? (
                      <span className="composer-mentions-popover__action">{reconnect ? "Reconnect" : "Connect"}</span>
                    ) : null}
                  </button>
                </li>
              )];
            }
            return [heading, (
              <li key={item.id} role="presentation">
                <button
                  type="button"
                  role="option" id={"composer-choice-" + index} tabIndex={-1}
                  aria-selected={active}
                  data-active={active || undefined}
                  className="composer-mentions-popover__row composer-mentions-popover__row--skill"
                  onMouseEnter={() => onHighlight?.(index)}
                  onClick={() => onSelectSkill?.(item)}
                >
                  <span className="composer-mentions-popover__skill-mark" aria-hidden="true"><BookOpen size={16} /></span>
                  <span className="composer-mentions-popover__text">
                    <span className="composer-mentions-popover__name">{item.name}</span>
                    <span className="composer-mentions-popover__meta">
                      {item.enabled ? item.description : "Turned off"}
                    </span>
                  </span>
                </button>
              </li>
            )];
          })}
        </ul>
      )}
    </div>
  );
}

export function ComposerMentionChips({ connectors = [], skills = [], onRemoveConnector, onRemoveSkill }) {
  if (!connectors.length && !skills.length) return null;
  return (
    <div className="composer-mentions-chips" aria-label="Selected connectors and skills">
      {connectors.map((entry) => (
        <span className="composer-mentions-chip" key={`c-${entry.id}`}>
          <ServiceLogo serviceId={entry.id} size={16} />
          <span>{entry.name}</span>
          <button type="button" aria-label={`Remove ${entry.name}`} onClick={() => onRemoveConnector?.(entry.id)}>
            <X size={14} aria-hidden="true" />
          </button>
        </span>
      ))}
      {skills.map((entry) => (
        <span className="composer-mentions-chip composer-mentions-chip--skill" key={`s-${entry.id}`}>
          <BookOpen size={16} aria-hidden="true" />
          <span>{entry.name}</span>
          <button type="button" aria-label={`Remove skill ${entry.name}`} onClick={() => onRemoveSkill?.(entry.id)}>
            <X size={14} aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>
  );
}
