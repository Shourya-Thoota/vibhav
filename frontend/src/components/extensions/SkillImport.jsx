import { useId, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, FileCode, GitBranch, Loader2, Upload, X } from "lucide-react";
import { Sheet } from "./Sheet.jsx";
import { formatSize, versionLabel } from "./extension-labels.js";

/**
 * Importing a skill: a SKILL.md or a .zip package (with its reference files), or a skill from a public GitHub repository.
 * Every step shows what the server actually returned: the parsed preview, any conflict with an existing skill, and its errors.
 * Nothing is saved until you confirm. New imports start in manual mode with reference sharing off (the server's rule).
 */
export function SkillImport({ open, initialSource = "file", api, onClose, onImported }) {
  const [source, setSource] = useState(initialSource);
  const [stage, setStage] = useState("pick"); // "pick" | "validating" | "preview"
  const [preview, setPreview] = useState(null);
  const [conflict, setConflict] = useState("rename");
  const [error, setError] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [githubUrl, setGithubUrl] = useState("");
  const [githubPreview, setGithubPreview] = useState(null);
  const [githubChoice, setGithubChoice] = useState(null);
  const [githubBusy, setGithubBusy] = useState(false);
  const fileRef = useRef(null);
  const titleId = useId();

  // Reset while rendering the opening frame, not in an effect: an effect would paint one frame of the last source first.
  const [shownFor, setShownFor] = useState(null);
  const opening = open ? initialSource : null;
  if (opening !== shownFor) {
    setShownFor(opening);
    if (open) {
      setSource(initialSource); setStage("pick"); setPreview(null); setError(null); setSaving(false);
      setGithubPreview(null); setGithubChoice(null); setGithubBusy(false);
    }
  }

  async function inspectFile(file) {
    if (!file) return;
    setError(null);
    setStage("validating");
    const formData = new FormData();
    formData.append("file", file);
    try {
      const res = await fetch("/api/skills/upload-preview", { method: "POST", body: formData, credentials: "same-origin" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "That file couldn’t be read as a skill.");
      setPreview({ ...data, fileName: file.name, fileSize: file.size });
      setConflict("rename");
      setStage("preview");
    } catch (err) {
      setError(err.message || "That file couldn’t be read as a skill.");
      setStage("pick");
    }
  }

  async function confirmFile() {
    if (!preview || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api("/api/skills/import", {
        method: "POST",
        body: JSON.stringify({
          name: preview.name, description: preview.description, instructions: preview.instructions, requiredConnectors: preview.requiredConnectors,
          triggers: preview.triggers, version: preview.version, imageStyle: preview.imageStyle, resources: preview.resources,
          overwrite: conflict === "overwrite", skillId: preview.conflict?.existingId,
        }),
      });
      await onImported(`“${res.skill?.name || preview.name}” imported.`);
    } catch (err) {
      setError(err.message || "The skill couldn’t be imported.");
      setSaving(false);
    }
  }

  async function findGitHub(event) {
    event?.preventDefault();
    if (!githubUrl.trim()) return;
    setError(null);
    setGithubBusy(true);
    setGithubPreview(null);
    setGithubChoice(null);
    try {
      const data = await api("/api/skills/github/preview", { method: "POST", body: JSON.stringify({ url: githubUrl.trim() }) });
      setGithubPreview(data);
      setGithubChoice((data.skills || []).find((entry) => !entry.error)?.path ?? null);
      if (!data.skills?.length) setError("That link has no SKILL.md file.");
    } catch (err) {
      setError(err.message || "That link couldn’t be read.");
    } finally {
      setGithubBusy(false);
    }
  }

  async function installGitHub() {
    if (!githubPreview || !githubChoice) return;
    setError(null);
    setGithubBusy(true);
    try {
      const res = await api("/api/skills/github/install", { method: "POST", body: JSON.stringify({ url: githubUrl.trim(), path: githubChoice, sha: githubPreview.sha }) });
      const name = res.skill?.name || "Skill";
      await onImported(res.updated ? `“${name}” updated from GitHub.` : `“${name}” installed from GitHub.`);
    } catch (err) {
      setError(err.message || "That skill couldn’t be installed.");
      setGithubBusy(false);
    }
  }

  const chosen = githubPreview?.skills?.find((entry) => entry.path === githubChoice);

  return (
    <Sheet open={open} onClose={() => { if (!saving && !githubBusy) onClose(); }} labelledBy={titleId} variant="side" className="ext-import">
      <div className="ext-detail">
        <header className="ext-detail__head">
          <div className="ext-detail__title">
            <h2 id={titleId}>Import a skill</h2>
            <p className="ext-detail__sub">Skills are reusable instructions. Connected actions still require your approval. New imports start in manual mode with reference sharing off.</p>
          </div>
          <button type="button" className="ext-icon-btn ext-detail__close" aria-label="Close import" onClick={onClose}><X aria-hidden="true" /></button>
        </header>

        <div className="ext-detail__body">
          {stage !== "preview" && (
            <div className="ext-seg" role="group" aria-label="Import from">
              <button type="button" aria-pressed={source === "file"} onClick={() => { setSource("file"); setError(null); }}><Upload aria-hidden="true" />File</button>
              <button type="button" aria-pressed={source === "github"} onClick={() => { setSource("github"); setError(null); }}><GitBranch aria-hidden="true" />GitHub</button>
            </div>
          )}

          {error && <p className="ext-notice" data-tone="error" role="alert"><AlertTriangle aria-hidden="true" />{error}</p>}

          {source === "file" && stage === "pick" && (
            <div
              className="ext-drop"
              data-dragging={dragging || undefined}
              role="button"
              tabIndex={0}
              aria-label="Choose a SKILL.md or .zip file"
              onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => { event.preventDefault(); setDragging(false); inspectFile(event.dataTransfer?.files?.[0]); }}
              onClick={() => fileRef.current?.click()}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); fileRef.current?.click(); } }}
            >
              <input ref={fileRef} type="file" accept=".md,.zip,.markdown" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; inspectFile(file); }} />
              <Upload aria-hidden="true" />
              <p className="ext-drop__title">Drop a file, or choose one</p>
              <p className="ext-field__hint">A SKILL.md, or a .zip with a SKILL.md and its reference files.</p>
            </div>
          )}

          {stage === "validating" && (
            <p className="ext-loading" role="status"><Loader2 className="ext-spin" aria-hidden="true" />Checking the file…</p>
          )}

          {source === "file" && stage === "preview" && preview && (
            <div className="ext-editor__stack">
              <p className="ext-import__file"><FileCode aria-hidden="true" /><span>{preview.fileName}</span><span className="ext-field__hint">{formatSize(preview.fileSize)}</span><span className="ext-state" data-tone="ok"><Check aria-hidden="true" />Valid skill</span></p>
              <label className="ext-field">
                <span className="ext-field__label">Name</span>
                <input className="ext-input" aria-label="Imported skill name" value={preview.name} onChange={(event) => setPreview({ ...preview, name: event.target.value })} />
              </label>
              {preview.description && <div className="ext-field"><span className="ext-field__label">Description</span><p className="ext-import__value">{preview.description}</p></div>}
              <dl className="ext-facts">
                {preview.version && <><dt>Version</dt><dd>{versionLabel(preview.version)}</dd></>}
                {preview.triggers?.length > 0 && <><dt>Matching phrases</dt><dd>{preview.triggers.join(", ")}</dd></>}
                {preview.requiredConnectors?.length > 0 && <><dt>Connectors</dt><dd>{preview.requiredConnectors.join(", ")}</dd></>}
                {preview.imageStyle && <><dt>Picture style</dt><dd>{preview.imageStyle}</dd></>}
              </dl>
              <details className="ext-disclosure" open>
                <summary>Instructions</summary>
                <pre className="ext-editor__file">{preview.instructions}</pre>
              </details>
              {preview.resources?.length > 0 && (
                <details className="ext-disclosure">
                  <summary>Reference files ({preview.resources.length})</summary>
                  <ul className="ext-files ext-files--plain" role="list">
                    {preview.resources.map((file) => <li key={file.path}><FileCode aria-hidden="true" /><span>{file.path}</span><span className="ext-field__hint">{formatSize(file.size)}</span></li>)}
                  </ul>
                </details>
              )}
              {preview.conflict && (
                <fieldset className="ext-group-box" data-tone="warn">
                  <legend>“{preview.conflict.existingName}” already exists</legend>
                  <label className="ext-check"><input type="radio" name="conflict" checked={conflict === "rename"} onChange={() => setConflict("rename")} /><span><strong>Keep both</strong><small>Import as “{preview.name} (Imported)”.</small></span></label>
                  <label className="ext-check"><input type="radio" name="conflict" checked={conflict === "overwrite"} onChange={() => setConflict("overwrite")} /><span><strong>Update the existing skill</strong><small>Its current content is kept in its history.</small></span></label>
                </fieldset>
              )}
              <div className="ext-row__actions ext-row__actions--end">
                <button type="button" className="ext-btn ext-btn--quiet" onClick={() => { setStage("pick"); setPreview(null); }}><ArrowLeft aria-hidden="true" /><span>Back</span></button>
                <button type="button" className="ext-btn ext-btn--strong" disabled={saving || !preview.name.trim() || !preview.instructions.trim()} aria-busy={saving || undefined} onClick={confirmFile}>
                  {saving ? <Loader2 className="ext-spin" aria-hidden="true" /> : null}<span>Confirm import</span>
                </button>
              </div>
            </div>
          )}

          {source === "github" && stage === "pick" && (
            <div className="ext-editor__stack">
              <form className="ext-inline-form" onSubmit={findGitHub}>
                <label className="ext-field ext-field--grow">
                  <span className="ext-field__label">Public GitHub link</span>
                  <input type="url" className="ext-input" inputMode="url" placeholder="https://github.com/owner/repo/tree/main/skills/name" value={githubUrl} disabled={githubBusy}
                    onChange={(event) => { setGithubUrl(event.target.value); setGithubPreview(null); setGithubChoice(null); }} aria-label="GitHub link" />
                </label>
                <button type="submit" className="ext-btn" disabled={!githubUrl.trim() || githubBusy} aria-busy={(githubBusy && !githubPreview) || undefined}>
                  {githubBusy && !githubPreview ? <Loader2 className="ext-spin" aria-hidden="true" /> : null}<span>Find skills</span>
                </button>
              </form>
              <p className="ext-field__hint">A repository, a folder or a SKILL.md file on github.com. Only public repositories can be read.</p>

              {githubPreview?.skills?.length > 0 && (
                <fieldset className="ext-choices">
                  <legend>{githubPreview.owner}/{githubPreview.repo}{githubPreview.ref ? <span className="ext-field__hint"> · {githubPreview.ref}</span> : null}</legend>
                  {githubPreview.skills.map((entry) => (
                    <label key={entry.path} className="ext-choice" data-disabled={entry.error ? true : undefined}>
                      <input type="radio" name="github-skill" value={entry.path} checked={githubChoice === entry.path} disabled={Boolean(entry.error)} onChange={() => setGithubChoice(entry.path)} />
                      <span className="ext-choice__text">
                        <span className="ext-choice__name">{entry.name}{entry.version ? <span className="ext-field__hint"> {versionLabel(entry.version)}</span> : null}
                          {entry.installed ? <span className="ext-state" data-tone="ok"><Check aria-hidden="true" />Installed{!entry.installed.upToDate && " · update available"}</span> : null}</span>
                        {entry.description ? <span className="ext-choice__meta">{entry.description}</span> : null}
                        <span className="ext-choice__meta">{entry.path}{entry.resources?.length ? ` · ${entry.resources.length === 1 ? "1 reference file" : `${entry.resources.length} reference files`}` : ""}</span>
                        {entry.error ? <span className="ext-choice__error">{entry.error}</span> : null}
                      </span>
                    </label>
                  ))}
                  {githubPreview.truncated ? <p className="ext-field__hint">This repository has more files than can be listed. Link to a skill’s folder to see it.</p> : null}
                </fieldset>
              )}
              {chosen?.instructions && (
                <details className="ext-disclosure"><summary>Review SKILL.md</summary><pre className="ext-editor__file">{chosen.instructions}</pre></details>
              )}
              <p className="ext-field__hint">A skill’s text is guidance only. It can’t connect services, run commands or reach your other data.</p>
              <div className="ext-row__actions ext-row__actions--end">
                <button type="button" className="ext-btn ext-btn--quiet" onClick={onClose}>Cancel</button>
                <button type="button" className="ext-btn ext-btn--strong" disabled={!githubChoice || githubBusy} aria-busy={(githubBusy && Boolean(githubPreview)) || undefined} onClick={installGitHub}>
                  {githubBusy && githubPreview ? <Loader2 className="ext-spin" aria-hidden="true" /> : null}
                  <span>{chosen?.installed ? "Update skill" : "Install skill"}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}

export default SkillImport;
