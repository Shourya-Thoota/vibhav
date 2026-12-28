import { useEffect, useId, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import { AlertTriangle, FileCode, History, Loader2, Plus, RotateCcw, Trash2, Upload, X } from "lucide-react";
import { Sheet } from "./Sheet.jsx";
import { LOCAL_ACTIONS, SkillTest } from "./SkillLibrary.jsx";
import { Switch } from "../ui/switch.jsx";
import { PLAIN_SERVICE_NAMES } from "./connector-directory.js";
import { formatSize, fullDate, toolLabel, versionLabel } from "./extension-labels.js";
import { useMediaQuery } from "../ui.jsx";

const MAX_FILES = 20;
const MAX_FILE_BYTES = 65536;

/** The editor's own copy of a skill: what the form edits, and what is compared to know whether anything changed. */
export function skillFormFrom(source = {}, settings = source.settings || {}) {
  return {
    name: source.name || "",
    description: source.description || "",
    instructions: source.instructions || "",
    triggers: Array.isArray(source.triggers) ? source.triggers.join(", ") : source.triggers || "",
    imageStyle: source.imageStyle || "",
    version: source.version || "",
    resources: (source.resources || []).map((file) => ({ path: file.path || "", content: file.content ?? "", size: file.size })),
    settings: { automatic: settings.automatic !== false, references: settings.references !== false, research: settings.research === true, action: settings.action || "none" },
  };
}

/** The SKILL.md a skill exports as (src/skills/export.js): front matter, a blank line, then the instructions. */
export function skillDocument(form, requiredConnectors = []) {
  const lines = ["---"];
  const triggers = form.triggers.split(",").map((t) => t.trim()).filter(Boolean);
  for (const [key, value] of Object.entries({ name: form.name, description: form.description, version: form.version, image_style: form.imageStyle, triggers, requiredConnectors })) {
    if (Array.isArray(value)) { if (value.length) lines.push(`${key}:`, ...value.map((item) => `  - ${JSON.stringify(String(item))}`)); }
    else if (value) lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  return [...lines, "---", "", form.instructions, ""].join("\n");
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Creating and editing a skill, in a panel the size of the page. Name and description on top; then four tabs: the instructions
 * (written beside their preview where there is room), how it runs and what it may use, its reference files, and its history.
 * Closing with unsaved changes asks first. Saving sends the same body the API always took; loading an earlier version only fills
 * the form, so nothing changes until you save, and permissions are never part of a version.
 */
export function SkillEditor({ open, skill = null, draft = null, onClose, onSave, api }) {
  const initial = useMemo(() => skillFormFrom(skill ?? draft ?? {}), [skill, draft]);
  const [form, setForm] = useState(initial);
  const [tab, setTab] = useState("instructions");
  const [pane, setPane] = useState("write");
  const [preview, setPreview] = useState("rendered");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [restored, setRestored] = useState(null);
  const wide = !useMediaQuery("(max-width: 1023px)");
  const titleId = useId();
  const fileRef = useRef(null);

  useEffect(() => { if (open) { setForm(initial); setTab("instructions"); setPane("write"); setError(""); setRestored(null); setSaving(false); } }, [open, initial]);

  const dirty = !same(form, initial);
  const revisions = skill?.revisions || [];
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  const setSettings = (patch) => setForm((current) => ({ ...current, settings: { ...current.settings, ...patch } }));
  const canSave = !saving && form.name.trim() && form.instructions.trim() && (dirty || !skill);

  function requestClose() {
    if (saving) return;
    if (dirty && !window.confirm(skill ? `Discard your unsaved changes to “${skill.name}”?` : "Discard this new skill?")) return;
    onClose();
  }
  function discard() {
    if (!dirty) return;
    if (!window.confirm("Discard your unsaved changes?")) return;
    setForm(initial);
    setRestored(null);
  }
  async function save(event) {
    event?.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      await onSave({
        ...form,
        resources: form.resources.map(({ path, content }) => ({ path, content })),
        triggers: form.triggers.split(",").map((entry) => entry.trim()).filter(Boolean),
        imageStyle: form.imageStyle.trim() || null,
      });
    } catch (err) {
      setError(err?.message || "Couldn’t save this skill. Try again.");
      setSaving(false);
    }
  }
  function restore(revision, index) {
    if (dirty && !window.confirm("Loading this version replaces your unsaved changes. Continue?")) return;
    setForm((current) => ({ ...skillFormFrom(revision, current.settings), settings: current.settings }));
    setRestored({ index, revision });
    setTab("instructions");
  }
  async function attach(files) {
    if (!files.length) return;
    if (files.length + form.resources.length > MAX_FILES || files.some((file) => file.size > MAX_FILE_BYTES)) { setError(`Choose up to ${MAX_FILES} files of 64 KB or less.`); return; }
    try {
      const additions = await Promise.all(files.map(async (file) => ({ path: "refs/" + file.name, content: await file.text(), size: file.size })));
      setForm((current) => ({ ...current, resources: [...current.resources, ...additions] }));
      setError("");
    } catch { setError("Couldn’t read those files."); }
  }

  // Ctrl/Cmd+S saves while the editor is open.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); save(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const tabs = [
    ["instructions", "Instructions"],
    ["behavior", "Behavior and access"],
    ["files", `Reference files${form.resources.length ? ` (${form.resources.length})` : ""}`],
    ["history", `History${revisions.length ? ` (${revisions.length})` : ""}`],
  ];
  const onTabKey = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const ids = tabs.map(([id]) => id);
    const at = ids.indexOf(tab);
    const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : (at + (event.key === "ArrowRight" ? 1 : -1) + ids.length) % ids.length;
    // currentTarget is cleared once the event finishes, so keep the tab list for the next frame.
    const list = event.currentTarget;
    setTab(ids[next]);
    requestAnimationFrame(() => list.querySelector(`[data-tab="${ids[next]}"]`)?.focus());
  };

  const writePane = (
    <div className="ext-editor__pane" data-pane="write">
      <div className="ext-editor__pane-head"><label htmlFor={`${titleId}-instructions`}>Instructions</label><span className="ext-field__hint">Markdown · {form.instructions.length.toLocaleString()} / 50,000</span></div>
      <textarea id={`${titleId}-instructions`} className="ext-input ext-input--code ext-editor__text" required maxLength={50000} spellCheck
        placeholder={"What should the assistant do when this skill is used?\n\n## Steps\n- …"} value={form.instructions} onChange={(event) => set({ instructions: event.target.value })} />
    </div>
  );
  const previewPane = (
    <div className="ext-editor__pane" data-pane="preview">
      <div className="ext-editor__pane-head">
        <span>Preview</span>
        <div className="ext-seg ext-seg--sm" role="group" aria-label="Preview as">
          <button type="button" aria-pressed={preview === "rendered"} onClick={() => setPreview("rendered")}>Formatted</button>
          <button type="button" aria-pressed={preview === "file"} onClick={() => setPreview("file")}>SKILL.md</button>
        </div>
      </div>
      {preview === "rendered" ? (
        <div className="ext-editor__preview ext-prose">
          {form.instructions.trim() ? <Markdown skipHtml disallowedElements={["img", "a"]} unwrapDisallowed>{form.instructions}</Markdown> : <p className="ext-field__hint">Nothing to preview yet.</p>}
        </div>
      ) : (
        <pre className="ext-editor__preview ext-editor__file">{skillDocument(form, skill?.requiredConnectors || [])}</pre>
      )}
    </div>
  );

  return (
    <Sheet open={open} onClose={requestClose} labelledBy={titleId} variant="page" className="ext-editor">
      <form className="ext-editor__form" onSubmit={save}>
        <header className="ext-editor__bar">
          <button type="button" className="ext-icon-btn" aria-label="Close editor" onClick={requestClose}><X aria-hidden="true" /></button>
          <div className="ext-editor__heading">
            <h2 id={titleId}>{skill ? "Edit skill" : "New skill"}</h2>
            <p className="ext-editor__status" role="status">
              {saving ? "Saving…" : dirty ? "Unsaved changes" : skill ? `${versionLabel(skill.version) || "Saved"}${skill.updatedAt ? ` · updated ${fullDate(skill.updatedAt)}` : ""}` : "Not saved yet"}
            </p>
          </div>
          <div className="ext-row__actions">
            {skill && <button type="button" className="ext-btn ext-btn--quiet" disabled={!dirty || saving} onClick={discard}>Discard</button>}
            <button type="submit" className="ext-btn ext-btn--strong" disabled={!canSave} aria-busy={saving || undefined}>
              {saving ? <Loader2 className="ext-spin" aria-hidden="true" /> : null}<span>{skill ? "Save changes" : "Create skill"}</span>
            </button>
          </div>
        </header>

        <div className="ext-editor__scroll">
          {error && <p className="ext-notice" data-tone="error" role="alert"><AlertTriangle aria-hidden="true" />{error}</p>}
          {restored && (
            <p className="ext-notice" data-tone="info" role="status">
              <History aria-hidden="true" />
              Loaded {versionLabel(restored.revision.version) || "an earlier version"} from {fullDate(restored.revision.updatedAt)}. Save to make it current; permissions stay as they are.
            </p>
          )}
          {draft?.templateInfo && (
            <p className="ext-editor__provenance">
              <span>{draft.templateInfo.category} template</span>
              <span>{draft.templateInfo.capabilities.join(" · ")}</span>
            </p>
          )}
          {skill?.source === "github" && (skill.sourceUrl || skill.sourceSha) && (
            <p className="ext-editor__provenance">
              <span>From GitHub</span>
              {skill.sourcePath ? <span>{skill.sourcePath}</span> : null}
              {skill.sourceRef ? <span>Branch {skill.sourceRef}</span> : null}
              {skill.sourceSha ? <span>Commit {skill.sourceSha.slice(0, 7)}</span> : null}
            </p>
          )}
          <div className="ext-editor__meta">
            <label className="ext-field">
              <span className="ext-field__label">Name</span>
              <input className="ext-input" required maxLength={80} value={form.name} placeholder="Weekly update" onChange={(event) => set({ name: event.target.value })} data-autofocus={!skill || undefined} />
            </label>
            <label className="ext-field ext-field--grow">
              <span className="ext-field__label">Description</span>
              <input className="ext-input" maxLength={300} value={form.description} placeholder="What it’s for, in one line" onChange={(event) => set({ description: event.target.value })} />
            </label>
          </div>

          <div className="ext-tabs ext-tabs--editor" role="tablist" aria-label="Skill sections" onKeyDown={onTabKey}>
            {tabs.map(([id, label]) => (
              <button key={id} type="button" role="tab" data-tab={id} id={`${titleId}-tab-${id}`} aria-controls={`${titleId}-panel-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} className="ext-tabs__tab" onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>

          <section role="tabpanel" id={`${titleId}-panel-${tab}`} aria-labelledby={`${titleId}-tab-${tab}`} className="ext-editor__panel" data-panel={tab}>
            {tab === "instructions" && (wide ? (
              <div className="ext-editor__split">{writePane}{previewPane}</div>
            ) : (
              <>
                <div className="ext-seg" role="group" aria-label="Instructions view">
                  <button type="button" aria-pressed={pane === "write"} onClick={() => setPane("write")}>Write</button>
                  <button type="button" aria-pressed={pane === "preview"} onClick={() => setPane("preview")}>Preview</button>
                </div>
                {pane === "write" ? writePane : previewPane}
              </>
            ))}

            {tab === "behavior" && (
              <div className="ext-editor__stack">
                <fieldset className="ext-group-box">
                  <legend>When it’s used</legend>
                  <Switch className="ui-switch--detail" checked={form.settings.automatic} onChange={(event) => setSettings({ automatic: event.target.checked })}
                    label="Use automatically" description="When a message matches the phrases below, the name or description. Turn off to use / in chat." />
                  <label className="ext-field">
                    <span className="ext-field__label">Matching phrases</span>
                    <input className="ext-input" maxLength={800} value={form.triggers} placeholder="weekly update, status report" onChange={(event) => set({ triggers: event.target.value })} />
                    <span className="ext-field__hint">Separate phrases with commas.</span>
                  </label>
                </fieldset>

                <fieldset className="ext-group-box">
                  <legend>What it runs</legend>
                  <label className="ext-field">
                    <span className="ext-field__label">Local action</span>
                    <select className="ext-input" value={form.settings.action} onChange={(event) => setSettings({ action: event.target.value })}>
                      {Object.entries(LOCAL_ACTIONS).map(([id, [label]]) => <option key={id} value={id}>{label}</option>)}
                    </select>
                    <span className="ext-field__hint" aria-live="polite">{LOCAL_ACTIONS[form.settings.action]?.[1] ?? LOCAL_ACTIONS.none[1]}</span>
                  </label>
                  {skill && <SkillTest key={skill.id + ":" + skill.settings?.action} skill={skill} api={api} />}
                  <label className="ext-field">
                    <span className="ext-field__label">Picture style</span>
                    <input className="ext-input" maxLength={200} value={form.imageStyle} placeholder="Flat colors, clean lines" onChange={(event) => set({ imageStyle: event.target.value })} />
                    <span className="ext-field__hint">Applied when this skill is used to make a picture.</span>
                  </label>
                  <label className="ext-field ext-field--short">
                    <span className="ext-field__label">Version</span>
                    <input className="ext-input" maxLength={40} value={form.version} placeholder="1.0" onChange={(event) => set({ version: event.target.value })} />
                  </label>
                </fieldset>

                <fieldset className="ext-group-box">
                  <legend>What it may use</legend>
                  <Switch className="ui-switch--detail" checked={form.settings.references} onChange={(event) => setSettings({ references: event.target.checked })}
                    label="Share reference files with the model" description="Only files relevant to the request are included." />
                  <Switch className="ui-switch--detail" checked={form.settings.research} onChange={(event) => setSettings({ research: event.target.checked })}
                    label="Search the web" description="For public questions that need current sources." />
                  {(skill?.requiredConnectors?.length > 0 || skill?.requiredTools?.length > 0) && (
                    <div className="ext-access">
                      <p className="ext-field__label">Connectors and tools it asks for</p>
                      <ul className="ext-access__list">
                        {(skill.requiredConnectors || []).map((id) => <li key={id}><strong>{PLAIN_SERVICE_NAMES[id] || id}</strong><span>Used only if you’ve connected it and turned it on.</span></li>)}
                        {(skill.requiredTools || []).map((name) => <li key={name}><strong>{toolLabel(name)}</strong><span>Follows that connector’s switches; anything that changes data asks you first.</span></li>)}
                      </ul>
                    </div>
                  )}
                  <p className="ext-field__hint">A skill never connects a service on its own. Actions that send, change or delete data always wait for your approval.</p>
                </fieldset>
              </div>
            )}

            {tab === "files" && (
              <div className="ext-editor__stack">
                <div className="ext-files__head">
                  <p className="ext-field__hint">Text files the skill can refer to: up to {MAX_FILES} files, 64 KB each and 256 KB in total.</p>
                  <div className="ext-row__actions">
                    <input ref={fileRef} type="file" multiple hidden accept=".txt,.md,.markdown,.csv,.yaml,.yml,.json" onChange={(event) => { const files = Array.from(event.target.files); event.target.value = ""; attach(files); }} />
                    <button type="button" className="ext-btn" onClick={() => fileRef.current?.click()} disabled={form.resources.length >= MAX_FILES}><Upload aria-hidden="true" /><span>Attach files</span></button>
                    <button type="button" className="ext-btn ext-btn--quiet" disabled={form.resources.length >= MAX_FILES} onClick={() => set({ resources: [...form.resources, { path: "", content: "" }] })}><Plus aria-hidden="true" /><span>New file</span></button>
                  </div>
                </div>
                {!form.resources.length && <p className="ext-empty-line">No reference files.</p>}
                <ul className="ext-files" role="list">
                  {form.resources.map((file, index) => {
                    const edit = (patch) => set({ resources: form.resources.map((item, j) => (j === index ? { ...item, ...patch } : item)) });
                    return (
                      <li key={index} className="ext-file">
                        <div className="ext-file__head">
                          <FileCode aria-hidden="true" />
                          <input className="ext-input ext-input--bare" required maxLength={200} aria-label={`Reference path ${index + 1}`} placeholder="refs/example.md" value={file.path} onChange={(event) => edit({ path: event.target.value })} />
                          <span className="ext-field__hint">{formatSize(new Blob([file.content || ""]).size)}</span>
                          <button type="button" className="ext-icon-btn" aria-label={`Remove reference ${index + 1}`} onClick={() => set({ resources: form.resources.filter((_, j) => j !== index) })}><Trash2 aria-hidden="true" /></button>
                        </div>
                        <textarea className="ext-input ext-input--code" aria-label={`Reference text ${index + 1}`} value={file.content} onChange={(event) => edit({ content: event.target.value })} />
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {tab === "history" && (
              <div className="ext-editor__stack">
                <ol className="ext-history" role="list">
                  <li className="ext-history__item" data-current>
                    <div>
                      <p className="ext-history__name">{versionLabel(skill?.version) || "Current version"}<span className="ext-history__tag">Current</span></p>
                      <p className="ext-field__hint">{skill?.updatedAt ? `Saved ${fullDate(skill.updatedAt)}` : "Not saved yet"}</p>
                    </div>
                  </li>
                  {revisions.map((revision, index) => (
                    <li key={index} className="ext-history__item">
                      <div>
                        <p className="ext-history__name">{versionLabel(revision.version) || `Earlier version ${revisions.length - index}`}</p>
                        <p className="ext-field__hint">Saved {fullDate(revision.updatedAt) || "at an unknown time"}{revision.name && revision.name !== form.name ? ` · named “${revision.name}”` : ""}</p>
                      </div>
                      <button type="button" className="ext-btn ext-btn--quiet" onClick={() => restore(revision, index)} aria-label={`Load ${versionLabel(revision.version) || `earlier version ${revisions.length - index}`} into the editor`}>
                        <RotateCcw aria-hidden="true" /><span>Load</span>
                      </button>
                    </li>
                  ))}
                </ol>
                <p className="ext-field__hint">{revisions.length ? "The last five saved versions are kept. Loading one fills the editor; nothing changes until you save, and permissions stay as they are." : "Earlier versions appear here after you save changes."}</p>
              </div>
            )}
          </section>
        </div>
      </form>
    </Sheet>
  );
}

export default SkillEditor;
