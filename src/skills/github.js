// Importing skills from GitHub (Stage 5 of the core AI overhaul, 2026-12-11).
//
// Accepts a repository URL, a directory in it (…/tree/<ref>/<path>), a SKILL.md (…/blob/<ref>/<path>/SKILL.md) or a raw file URL. The
// repository is read at one commit (its sha is the installed version), every SKILL.md in scope is offered (a repository can hold many
// skills), and a skill is installed with the text reference files beside it.
//
// Safety: only two fixed hosts are ever contacted (api.github.com and raw.githubusercontent.com), every part of the URL is validated
// before it is used, redirects are refused, each response is size-capped and time-limited, and symlinks and submodules are skipped. The
// server always fetches what it installs itself; it never takes skill text from the page. Imported text is untrusted (selection.js).
import { MAX_RESOURCE_BYTES, MAX_RESOURCE_FILES, RESOURCE_EXTENSIONS, boundedResources, parseSkillDocument } from "./format.js";

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
const TIMEOUT_MS = 8_000;
const MAX_SKILL_BYTES = 200 * 1024;
const MAX_JSON_BYTES = 5 * 1024 * 1024;
const MAX_CANDIDATES = 50;
const MAX_PREVIEWED = 12;
const MAX_DEPTH = 8;

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const REF = /^[A-Za-z0-9._-]{1,100}$/;
const SEGMENT = /^[A-Za-z0-9._@+ -]{1,100}$/;

export class GitHubImportError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
const invalid = () => new GitHubImportError("github-url-invalid", "Paste a GitHub link to a repository, a folder in it, or a SKILL.md file.");

/** Parses a GitHub link into { owner, repo, ref, path }. ref and path may be null. Throws for anything else. */
export function parseGitHubUrl(value) {
  const raw = String(value ?? "").trim();
  // Dot segments and encoded dots or slashes are refused before parsing (the URL parser would quietly resolve them).
  if (raw.length > 500 || /%2e|%2f|%5c|\\|\/\.\.?(?:\/|$|\?|#)/i.test(raw)) throw invalid();
  let url;
  try { url = new URL(raw); } catch { throw invalid(); }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) throw invalid();
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { throw invalid(); } });
  let owner; let repo; let ref = null; let rest = [];
  if (host === "github.com" || host === "www.github.com") {
    [owner, repo] = parts;
    if (parts[2] === "tree" || parts[2] === "blob") { ref = parts[3] ?? null; rest = parts.slice(4); if (!ref) throw invalid(); }
    else if (parts.length > 2) throw invalid();
  } else if (host === "raw.githubusercontent.com") {
    [owner, repo, ref] = parts;
    rest = parts.slice(3);
    if (!ref || !rest.length) throw invalid();
  } else throw invalid();
  repo = String(repo ?? "").replace(/\.git$/i, "");
  if (!OWNER.test(owner ?? "") || !REPO.test(repo) || repo === "." || repo === "..") throw invalid();
  if (ref !== null && !REF.test(ref)) throw new GitHubImportError("github-ref-unsupported", "Use a branch, tag or commit name without slashes, or link the repository itself.");
  if (rest.length > MAX_DEPTH || rest.some((segment) => !SEGMENT.test(segment) || segment === "." || segment === "..")) throw invalid();
  return { owner, repo, ref, path: rest.length ? rest.join("/") : null };
}

const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

async function readCapped(response, maxBytes) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) { void response.body?.cancel?.().catch(() => {}); throw new GitHubImportError("github-too-large", "That file is too large to import.", 413); }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) throw new GitHubImportError("github-too-large", "That file is too large to import.", 413);
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { void reader.cancel().catch(() => {}); throw new GitHubImportError("github-too-large", "That file is too large to import.", 413); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function failure(response) {
  if (response.status === 404) return new GitHubImportError("github-not-found", "That repository, folder or file wasn't found, or it isn't public.", 404);
  if (response.status === 403 || response.status === 429) return new GitHubImportError("github-rate-limited", "GitHub is limiting requests right now. Try again in a few minutes.", 429);
  if (response.status >= 300 && response.status < 400) return new GitHubImportError("github-moved", "That repository has moved. Paste its current link.", 400);
  return new GitHubImportError("github-unavailable", "GitHub couldn't be reached. Try again shortly.", 502);
}

function client(fetchImpl) {
  const get = async (url, { json = true, maxBytes = MAX_JSON_BYTES } = {}) => {
    let response;
    try {
      response = await fetchImpl(url, {
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: json ? "application/vnd.github+json" : "text/plain", "User-Agent": "VibhavGPT-skill-import", "X-GitHub-Api-Version": "2022-11-28" },
      });
    } catch (error) {
      if (error instanceof GitHubImportError) throw error;
      throw new GitHubImportError("github-unavailable", "GitHub couldn't be reached. Try again shortly.", 502);
    }
    if (!response.ok) { void response.body?.cancel?.().catch(() => {}); throw failure(response); }
    const text = await readCapped(response, maxBytes);
    if (!json) return text;
    try { return JSON.parse(text); } catch { throw new GitHubImportError("github-unavailable", "GitHub returned something unreadable. Try again shortly.", 502); }
  };
  return { get };
}

/** The commit a link points at: { sha, ref } (the default branch when the link names none). */
async function resolveCommit({ owner, repo, ref }, http) {
  const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  let useRef = ref;
  if (!useRef) {
    const info = await http.get(base);
    useRef = typeof info?.default_branch === "string" && REF.test(info.default_branch) ? info.default_branch : null;
    if (!useRef) throw new GitHubImportError("github-ref-unsupported", "That repository's default branch can't be imported by link. Link a tag or commit instead.");
  }
  const commit = await http.get(`${base}/commits/${encodeURIComponent(useRef)}`);
  const sha = typeof commit?.sha === "string" && /^[0-9a-f]{40}$/.test(commit.sha) ? commit.sha : null;
  if (!sha) throw new GitHubImportError("github-unavailable", "GitHub returned something unreadable. Try again shortly.", 502);
  return { sha, ref: useRef };
}

async function treeAt({ owner, repo }, sha, http) {
  const tree = await http.get(`${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${sha}?recursive=1`);
  // Files only: no symlinks (120000) or submodules (commit entries); every path is checked like a link's.
  const files = (Array.isArray(tree?.tree) ? tree.tree : []).slice(0, 20_000)
    .filter((entry) => entry?.type === "blob" && entry.mode !== "120000" && typeof entry.path === "string")
    .filter((entry) => { const parts = entry.path.split("/"); return parts.length <= MAX_DEPTH + 1 && parts.every((part) => SEGMENT.test(part) && part !== "." && part !== ".."); })
    .map((entry) => ({ path: entry.path, size: Number(entry.size) || 0 }));
  return { files, truncated: tree?.truncated === true };
}

const dirOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const isSkillFile = (path) => path.split("/").pop().toLowerCase() === "skill.md";
const within = (path, dir) => !dir || path === dir || path.startsWith(`${dir}/`);
const extension = (path) => { const name = path.split("/").pop(); const dot = name.lastIndexOf("."); return dot > 0 ? name.slice(dot).toLowerCase() : ""; };

/** The SKILL.md files a link covers (a file link: that file; a folder: every SKILL.md under it). */
function candidatesFor(files, path) {
  if (path && /\.(md|markdown)$/i.test(path)) {
    const file = files.find((entry) => entry.path === path);
    if (!file) throw new GitHubImportError("github-not-found", "That repository, folder or file wasn't found, or it isn't public.", 404);
    return [file];
  }
  const found = files.filter((entry) => isSkillFile(entry.path) && within(entry.path, path ?? "")).slice(0, MAX_CANDIDATES);
  if (!found.length) throw new GitHubImportError("github-no-skill", "No SKILL.md was found there. Link a folder that contains one, or the SKILL.md itself.", 404);
  return found;
}

const rawUrl = ({ owner, repo }, sha, path) => `${RAW}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${sha}/${encodePath(path)}`;
const sourceUrlFor = ({ owner, repo }, ref, path) => `https://github.com/${owner}/${repo}${path ? `/tree/${ref}/${encodePath(path)}` : ""}`;

async function readSkill(target, sha, file, http) {
  if (file.size > MAX_SKILL_BYTES) throw new GitHubImportError("github-too-large", "That SKILL.md is too large to import.", 413);
  const content = await http.get(rawUrl(target, sha, file.path), { json: false, maxBytes: MAX_SKILL_BYTES });
  try {
    return parseSkillDocument(content, { fallbackName: dirOf(file.path).split("/").pop() || target.repo });
  } catch (error) {
    throw new GitHubImportError("github-skill-invalid", `${file.path}: ${error.message}`, 422);
  }
}

/**
 * What a link offers, without installing anything: { owner, repo, ref, sha, truncated, skills: [{ path, name, description, version,
 * triggers, resources: [{ path, size }], error? }] }.
 */
export async function previewGitHubSkills(link, { fetchImpl = fetch } = {}) {
  const target = parseGitHubUrl(link);
  const http = client(fetchImpl);
  const { sha, ref } = await resolveCommit(target, http);
  const { files, truncated } = await treeAt(target, sha, http);
  const candidates = candidatesFor(files, target.path);
  const skillDirs = candidates.map((file) => dirOf(file.path));
  const skills = [];
  for (const [index, file] of candidates.entries()) {
    const dir = dirOf(file.path);
    const resources = resourceFiles(files, dir, file.path, skillDirs).map(({ path, size }) => ({ path, size }));
    if (index >= MAX_PREVIEWED) { skills.push({ path: file.path, name: dir.split("/").pop() || target.repo, description: "", resources, error: "Link directly to this folder to review it." }); continue; }
    try {
      const parsed = await readSkill(target, sha, file, http);
      skills.push({ path: file.path, instructions: parsed.instructions, name: parsed.name, description: parsed.description, version: parsed.version, triggers: parsed.triggers, resources });
    } catch (error) {
      if (error.code === "github-rate-limited") throw error;
      skills.push({ path: file.path, name: dir.split("/").pop() || target.repo, description: "", resources, error: error.message });
    }
  }
  return { owner: target.owner, repo: target.repo, ref, sha, truncated, skills };
}

// Reference files: text files in the skill's folder and below it (not inside another skill's folder), within the limits.
function resourceFiles(files, dir, skillPath, skillDirs) {
  return files
    .filter((entry) => entry.path !== skillPath && within(entry.path, dir) && RESOURCE_EXTENSIONS.has(extension(entry.path)) && !isSkillFile(entry.path))
    .filter((entry) => !skillDirs.some((other) => other !== dir && other.length > dir.length && within(entry.path, other)))
    .filter((entry) => entry.path.split("/").length - (dir ? dir.split("/").length : 0) <= 4 && entry.size <= MAX_RESOURCE_BYTES)
    .slice(0, MAX_RESOURCE_FILES);
}

/**
 * One skill from a link, ready to store: the parsed SKILL.md, its reference files, and where it came from. `skillPath` picks one SKILL.md
 * when the link covers several (as returned by previewGitHubSkills).
 */
export async function fetchGitHubSkill(link, { skillPath = null, ref: overrideRef = null, fetchImpl = fetch } = {}) {
  const parsedLink = parseGitHubUrl(link);
  const target = overrideRef ? { ...parsedLink, ref: overrideRef } : parsedLink;
  const http = client(fetchImpl);
  const { sha, ref } = await resolveCommit(target, http);
  const { files } = await treeAt(target, sha, http);
  const candidates = candidatesFor(files, target.path);
  const file = skillPath ? candidates.find((entry) => entry.path === skillPath) : candidates.length === 1 ? candidates[0] : null;
  if (!file) {
    throw new GitHubImportError(skillPath ? "github-not-found" : "github-choose-skill", skillPath ? "That skill isn't in this repository any more." : "This link has more than one skill. Choose which one to install.", skillPath ? 404 : 409);
  }
  const parsed = await readSkill(target, sha, file, http);
  const dir = dirOf(file.path);
  const wanted = resourceFiles(files, dir, file.path, candidates.map((entry) => dirOf(entry.path)));
  const fetched = [];
  for (const entry of wanted) {
    const content = await http.get(rawUrl(target, sha, entry.path), { json: false, maxBytes: MAX_RESOURCE_BYTES }).catch((error) => { if (error.code === "github-rate-limited") throw error; return null; });
    if (content !== null) fetched.push({ path: dir ? entry.path.slice(dir.length + 1) : entry.path, name: entry.path.split("/").pop(), content });
  }
  const { resources, skipped } = boundedResources(fetched);
  return {
    ...parsed,
    resources,
    skippedResources: skipped + (wanted.length - fetched.length),
    source: "github",
    sourceUrl: sourceUrlFor(target, ref, dir),
    sourcePath: file.path,
    sourceRef: ref,
    sourceSha: sha,
  };
}

/** Where an installed GitHub skill stands: { sha, ref, changed } against its stored commit, without changing anything. */
export async function checkGitHubSkill(skill, { fetchImpl = fetch } = {}) {
  if (skill?.source !== "github" || !skill.sourceUrl) throw new GitHubImportError("skill-not-from-github", "This skill wasn't installed from GitHub.");
  const target = parseGitHubUrl(skill.sourceUrl);
  const { sha, ref } = await resolveCommit({ ...target, ref: skill.sourceRef ?? null }, client(fetchImpl));
  return { sha, ref, changed: sha !== skill.sourceSha };
}
