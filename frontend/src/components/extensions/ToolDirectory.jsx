import { useState } from "react";

export default function ToolDirectory({ connector, name, system, onToggle }) {
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(null);
  const [error, setError] = useState("");
  async function changeAccess(tool, enabled) {
    setPending(tool);
    setError("");
    try {
      await onToggle(tool, enabled);
    } catch (err) {
      setError(err.message || "Could not save this permission.");
    } finally {
      setPending(null);
    }
  }
  const tools = connector.tools || [];
  const matching = tools.filter(tool => [tool.name, tool.description, tool.risk].join(" ").replaceAll("_"," ").toLowerCase().includes(query.toLowerCase().trim()));
  const linked = connector.status === "connected";
  const connected = linked && connector.enabled && connector.fullyAuthorized !== false;
  return (
    <details className="tool-directory">
      <summary>Tools and permissions{tools.length ? " · " + tools.length : ""}</summary>
      <p>{system ? "Uses a built-in service." : connected ? "Enabled for this account. Each tool still requires access from the provider." : "Access is restricted. Check connection and permissions before use."}</p>
      {!system && <p>Relevant requests go to {name}. Results can appear in chat. Changes require your approval.</p>}
      {!system && linked && <p>These switches limit access in VibhavOS. They cannot grant provider permissions or turn on a disabled service.</p>}
      {connector.scopes?.length > 0 && <p>Reported permissions · {connector.scopes.join(", ")}</p>}
      {tools.length > 0 && <input type="search" className="input" aria-label={"Search " + name + " tools"} placeholder="Search tools" value={query} onChange={e => setQuery(e.target.value)} />}
      {error && <p role="alert">{error}</p>}
      {matching.map(tool => (
        <section key={tool.name}>
          {!system && linked && onToggle && (
            <label className="tool-access">
              <input type="checkbox" checked={!connector.blockedTools?.includes(tool.name)}
                disabled={pending !== null} onChange={e => changeAccess(tool.name, e.target.checked)} />
              <strong>Allow {tool.name.replaceAll("_", " ")}</strong>
            </label>
          )}
          {(system || !linked || !onToggle) && <strong>{tool.name.replaceAll("_", " ")}</strong>}
          <small>{tool.confirmation ? "Approval required" : "Read only"}</small>
          <p>{tool.description}</p>
          {tool.fields.length > 0 && <small>Inputs · {tool.fields.join(", ")}</small>}
          {tool.warning && <p>{tool.warning}</p>}
        </section>
      ))}
      {!matching.length && <p role="status">{tools.length ? "No matching tools." : "Tool details unavailable."}</p>}
    </details>
  );
}
