import { useId, useMemo, useState } from "react";
import { AlertTriangle, Check, Loader2, Search, ShieldCheck, X } from "lucide-react";
import { ServiceLogo } from "./ServiceLogo.jsx";
import { Switch } from "../ui/switch.jsx";
import { connectorState, displayServiceName, groupTools, isSystemConnector, matchesQuery, toolKind, toolLabel, toolSummary } from "./extension-labels.js";
import { connectorNeedsPermissions } from "./connector-directory.js";

export { connectorState };

function ToolRow({ tool, connector, editable, pending, onChange }) {
  const kind = toolKind(tool);
  const allowed = !connector.blockedTools?.includes(tool.name);
  const id = useId();
  return (
    <li className="ext-tool" data-kind={kind} data-allowed={allowed || undefined}>
      <div className="ext-tool__text">
        <p className="ext-tool__name" id={id}>{toolLabel(tool.name)}</p>
        <p className="ext-tool__desc">{toolSummary(tool.description)}</p>
        {tool.warning && <p className="ext-tool__warn"><AlertTriangle aria-hidden="true" />{tool.warning}</p>}
        {tool.fields?.length > 0 && <p className="ext-tool__fields"><span>Inputs: </span>{tool.fields.map((field) => field.replaceAll("_", " ")).join(" · ")}</p>}
      </div>
      {editable ? (
        <Switch className="ext-tool__switch" checked={allowed} disabled={pending} ariaLabel={`Allow ${toolLabel(tool.name)}`} ariaDescribedBy={id}
          onChange={(event) => onChange(tool.name, event.target.checked)} />
      ) : (
        <span className="ext-tool__state">{allowed ? (kind === "read" ? "Allowed" : "Asks first") : "Blocked"}</span>
      )}
    </li>
  );
}

/**
 * Everything about one connector, opened from its card: state, account, what it can read, what it can do (always after you
 * approve), a switch per tool, and where requests go. The tool switches only narrow access inside VibhavGPT; they never grant a
 * provider permission (src/connectors/service.js stores them as blocked_tools).
 */
export function ConnectorDetail({ connector, op, onClose, onConnect, onDisconnect, onToggleEnabled, onToggleTool, headingId }) {
  const [query, setQuery] = useState("");
  const [pendingTool, setPendingTool] = useState(null);
  const [toolError, setToolError] = useState("");
  const name = displayServiceName(connector);
  const state = connectorState(connector);
  const system = isSystemConnector(connector);
  const connected = connector.status === "connected";
  const planned = connector.availability === "planned";
  const linked = connected && !system;
  const editable = linked && Boolean(onToggleTool);
  const tools = connector.tools || [];
  const shown = useMemo(() => tools.filter((tool) => matchesQuery([toolLabel(tool.name), tool.description, tool.name, ...(tool.fields || [])].join(" ").toLowerCase(), query)), [tools, query]);
  const { reads, actions } = groupTools(shown);
  const account = connector.metadata?.accountName || connector.metadata?.email;
  const busy = Boolean(op);
  const needsReconnect = ["needs_reconnect", "verification_required"].includes(connector.status) || connectorNeedsPermissions(connector);

  async function changeTool(tool, enabled) {
    setPendingTool(tool);
    setToolError("");
    try { await onToggleTool(tool, enabled); }
    catch (err) { setToolError(err?.message || "Couldn’t save this permission. Try again."); }
    finally { setPendingTool(null); }
  }

  const primary = planned ? null : system ? null : connected ? (
    needsReconnect
      ? <button type="button" className="ext-btn ext-btn--strong" onClick={() => onConnect(connector)} disabled={busy} aria-busy={op === "connecting" || op === "waiting" || undefined}>
          {op === "connecting" || op === "waiting" ? <Loader2 className="ext-spin" aria-hidden="true" /> : null}<span>Reconnect</span>
        </button>
      : null
  ) : connector.status === "configuration_required" ? (
    <button type="button" className="ext-btn" disabled aria-label={`${name} requires owner setup`}><span>Setup required</span></button>
  ) : (
    <button type="button" className="ext-btn ext-btn--strong" onClick={() => onConnect(connector)} disabled={busy} aria-busy={op === "connecting" || op === "waiting" || undefined}
      aria-label={`${connector.status === "needs_reconnect" || connector.status === "verification_required" ? "Reconnect" : "Connect"} ${name}`}>
      {op === "connecting" || op === "waiting" ? <Loader2 className="ext-spin" aria-hidden="true" /> : null}
      <span>{op === "waiting" ? "Waiting for sign-in…" : op === "connecting" ? "Connecting…" : connector.status === "needs_reconnect" || connector.status === "verification_required" ? "Reconnect" : "Connect"}</span>
    </button>
  );

  return (
    <div className="ext-detail">
      <header className="ext-detail__head">
        <span className="ext-logo ext-logo--lg" aria-hidden="true"><ServiceLogo serviceId={connector.id} size={40} /></span>
        <div className="ext-detail__title">
          <h2 id={headingId}>{name}</h2>
          <p className="ext-detail__sub">
            <span className="ext-state" data-tone={state.tone}>{state.tone === "ok" ? <Check aria-hidden="true" /> : state.tone === "warn" ? <AlertTriangle aria-hidden="true" /> : null}{state.label}</span>
            {connector.category ? <span className="ext-detail__dot">{connector.category}</span> : null}
          </p>
        </div>
        <button type="button" className="ext-icon-btn ext-detail__close" aria-label="Close details" onClick={onClose}><X aria-hidden="true" /></button>
      </header>

      <div className="ext-detail__body">
        {connector.description && <p className="ext-detail__lede">{connector.description}</p>}

        {(primary || linked) && (
          <section className="ext-detail__section ext-detail__actions" aria-label="Connection">
            {linked && account && (
              <p className="ext-detail__account"><span>Account</span><strong title={account}>{account}</strong></p>
            )}
            <div className="ext-row__actions">
              {primary}
              {linked && (
                <>
                  <Switch checked={Boolean(connector.enabled)} onChange={() => onToggleEnabled(connector)} disabled={busy}
                    ariaLabel={`Use ${name} in chat`} text={connector.enabled ? "On in chat" : "Off in chat"} />
                  <button type="button" className="ext-btn ext-btn--quiet ext-btn--danger" onClick={() => onDisconnect(connector)} disabled={busy} aria-busy={op === "disconnecting" || undefined} aria-label={`Disconnect ${name}`}>
                    {op === "disconnecting" ? <Loader2 className="ext-spin" aria-hidden="true" /> : null}<span>Disconnect</span>
                  </button>
                </>
              )}
            </div>
          </section>
        )}

        {connector.blockerNotice && state.tone !== "ok" && (
          <p className="ext-notice" data-tone={state.tone === "warn" ? "warn" : "info"} role="note"><AlertTriangle aria-hidden="true" />{connector.blockerNotice}</p>
        )}
        {planned && <p className="ext-notice" data-tone="info" role="note">Planned connectors can’t be connected yet, and nothing is sent to them.</p>}

        {!planned && (
          <section className="ext-detail__section" aria-labelledby={`${headingId}-tools`}>
            <div className="ext-detail__section-head">
              <h3 id={`${headingId}-tools`}>What {name} can do</h3>
              {tools.length > 0 && <span className="ext-detail__count">{tools.length} {tools.length === 1 ? "tool" : "tools"}</span>}
            </div>
            {editable && <p className="ext-detail__hint">Switches limit what VibhavOS may use. They can’t grant permissions the provider hasn’t.</p>}
            {tools.length > 5 && (
              <label className="ext-search ext-search--sm">
                <Search aria-hidden="true" />
                <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search tools" aria-label={`Search ${name} tools`} />
              </label>
            )}
            {toolError && <p className="ext-notice" data-tone="error" role="alert">{toolError}</p>}
            {reads.length > 0 && (
              <div className="ext-tools">
                <h4 className="ext-tools__title">Reads<span>Runs when a request needs it</span></h4>
                <ul role="list">{reads.map((tool) => <ToolRow key={tool.name} tool={tool} connector={connector} editable={editable} pending={pendingTool !== null} onChange={changeTool} />)}</ul>
              </div>
            )}
            {actions.length > 0 && (
              <div className="ext-tools">
                <h4 className="ext-tools__title">Actions<span>Always asks for your approval first</span></h4>
                <ul role="list">{actions.map((tool) => <ToolRow key={tool.name} tool={tool} connector={connector} editable={editable} pending={pendingTool !== null} onChange={changeTool} />)}</ul>
              </div>
            )}
            {!shown.length && <p className="ext-detail__hint" role="status">{tools.length ? "No tools match." : "Tool details aren’t available for this connector."}</p>}
          </section>
        )}

        <section className="ext-detail__section ext-detail__privacy" aria-labelledby={`${headingId}-privacy`}>
          <h3 id={`${headingId}-privacy`}><ShieldCheck aria-hidden="true" />Data and privacy</h3>
          {system ? (
            <p>Built into VibhavOS. It uses a public service and needs no account.</p>
          ) : planned ? (
            <p>Not available yet. No account can be linked and no data is exchanged.</p>
          ) : (
            <>
              <p>When a request needs {name}, VibhavOS sends the relevant query to it and shows what comes back in your chat. Anything that would change, send or delete data waits for your approval.</p>
              <p>Disconnecting removes VibhavOS’s access. It doesn’t delete anything in your {name} account.</p>
            </>
          )}
          {connector.scopes?.length > 0 && (
            <details className="ext-detail__scopes">
              <summary>Permissions reported by {name}</summary>
              <ul>{connector.scopes.map((scope) => <li key={scope}><code>{scope}</code></li>)}</ul>
            </details>
          )}
        </section>
      </div>
    </div>
  );
}

export default ConnectorDetail;
