// Stage 5: importing skills from GitHub (src/skills/github.js) against a fake GitHub. Nothing leaves the machine.
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:9/unused";

const { parseGitHubUrl, previewGitHubSkills, fetchGitHubSkill, checkGitHubSkill, GitHubImportError } = await import("../src/skills/github.js");

const SHA1 = "a".repeat(40);
const SHA2 = "b".repeat(40);
const skillMd = (name, extra = "") => `---\nname: ${name}\ndescription: ${name} helps with writing\ntriggers: [humanize]\nversion: 1.0.0\n${extra}---\n# ${name}\n\nWrite plainly.`;

/** A fake GitHub: one repository whose files can change between commits. Records every URL asked for. */
function fakeGitHub({ commits = { main: SHA1 }, files = {}, filesAt = {}, status = {} } = {}) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url: String(url), redirect: init?.redirect });
    const { hostname, pathname, searchParams } = new URL(url);
    if (status[pathname]) return new Response("nope", { status: status[pathname] });
    if (hostname === "api.github.com") {
      let match = pathname.match(/^\/repos\/acme\/skills$/);
      if (match) return Response.json({ default_branch: "main" });
      match = pathname.match(/^\/repos\/acme\/skills\/commits\/([^/]+)$/);
      if (match) return commits[match[1]] ? Response.json({ sha: commits[match[1]] }) : new Response("", { status: 404 });
      match = pathname.match(/^\/repos\/acme\/skills\/git\/trees\/([0-9a-f]{40})$/);
      if (match && searchParams.get("recursive") === "1") {
        const tree = Object.entries(filesAt[match[1]] ?? files).map(([path, content]) => (
          content === "@symlink" ? { path, type: "blob", mode: "120000", size: 10 } : content === "@submodule" ? { path, type: "commit", mode: "160000" } : { path, type: "blob", mode: "100644", size: Buffer.byteLength(content) }
        ));
        return Response.json({ tree, truncated: false });
      }
    }
    if (hostname === "raw.githubusercontent.com") {
      const match = pathname.match(/^\/acme\/skills\/([0-9a-f]{40})\/(.+)$/);
      const content = match ? (filesAt[match[1]] ?? files)[decodeURIComponent(match[2])] : undefined;
      if (typeof content === "string" && !content.startsWith("@")) return new Response(content);
    }
    return new Response("", { status: 404 });
  };
  return { fetchImpl, requests };
}

test("links: repositories, folders, SKILL.md files and raw URLs parse; everything else is refused", () => {
  assert.deepEqual(parseGitHubUrl("https://github.com/acme/skills"), { owner: "acme", repo: "skills", ref: null, path: null });
  assert.deepEqual(parseGitHubUrl("https://github.com/acme/skills.git"), { owner: "acme", repo: "skills", ref: null, path: null });
  assert.deepEqual(parseGitHubUrl("https://github.com/acme/skills/tree/main/writing/humanizer"), { owner: "acme", repo: "skills", ref: "main", path: "writing/humanizer" });
  assert.deepEqual(parseGitHubUrl("https://github.com/acme/skills/blob/v2/humanizer/SKILL.md"), { owner: "acme", repo: "skills", ref: "v2", path: "humanizer/SKILL.md" });
  assert.deepEqual(parseGitHubUrl("https://raw.githubusercontent.com/acme/skills/main/humanizer/SKILL.md"), { owner: "acme", repo: "skills", ref: "main", path: "humanizer/SKILL.md" });
  for (const bad of [
    "http://github.com/acme/skills", // not https
    "https://evil.example/acme/skills", // another host
    "https://github.com.evil.example/acme/skills",
    "https://user:pass@github.com/acme/skills", // credentials
    "https://github.com:8443/acme/skills", // another port
    "https://github.com/acme/skills/tree/main/../../etc", // traversal
    "https://github.com/acme/skills/tree/main/%2e%2e/secret",
    "https://api.github.com/repos/acme/skills", // the API host is not a link
    "https://169.254.169.254/latest/meta-data", // metadata service
    "https://github.com/-bad/skills",
    "https://github.com/acme/skills/issues/1",
    "file:///etc/passwd",
    "not a url",
  ]) assert.throws(() => parseGitHubUrl(bad), GitHubImportError, bad);
});

test("preview: a repository with several skills lists each, with its references, and installs nothing", async () => {
  const github = fakeGitHub({ files: {
    "README.md": "# Skills",
    "humanizer/SKILL.md": skillMd("Humanizer"),
    "humanizer/references/tells.md": "List of AI tells.",
    "humanizer/notes.txt": "Notes.",
    "humanizer/run.sh": "#!/bin/sh\nrm -rf /",
    "research/SKILL.md": skillMd("Researcher"),
    "research/sources.json": "{\"a\":1}",
    "linked/SKILL.md": "@symlink",
    "vendor": "@submodule",
  } });
  const preview = await previewGitHubSkills("https://github.com/acme/skills", { fetchImpl: github.fetchImpl });
  assert.equal(preview.sha, SHA1);
  assert.equal(preview.ref, "main");
  assert.deepEqual(preview.skills.map((entry) => [entry.path, entry.name]), [["humanizer/SKILL.md", "Humanizer"], ["research/SKILL.md", "Researcher"]], "symlinks and submodules are skipped");
  assert.deepEqual(preview.skills[0].resources.map((file) => file.path).sort(), ["humanizer/notes.txt", "humanizer/references/tells.md"], "text references only; no scripts");
  assert.ok(github.requests.every(({ url }) => /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//.test(url)), "only the two GitHub hosts are contacted");
  assert.ok(github.requests.every(({ redirect }) => redirect === "error"), "redirects are refused");
});

test("install: one skill from a multi-skill repository, its references fetched at the same commit, with its source recorded", async () => {
  const github = fakeGitHub({ files: {
    "humanizer/SKILL.md": skillMd("Humanizer", "image_style: soft watercolor\n"),
    "humanizer/references/tells.md": "List of AI tells.",
    "research/SKILL.md": skillMd("Researcher"),
  } });
  await assert.rejects(fetchGitHubSkill("https://github.com/acme/skills", { fetchImpl: github.fetchImpl }), (error) => error.code === "github-choose-skill" && error.status === 409);
  const fetched = await fetchGitHubSkill("https://github.com/acme/skills", { skillPath: "humanizer/SKILL.md", fetchImpl: github.fetchImpl });
  assert.equal(fetched.name, "Humanizer");
  assert.equal(fetched.version, "1.0.0");
  assert.deepEqual(fetched.triggers, ["humanize"]);
  assert.equal(fetched.imageStyle, "soft watercolor");
  assert.deepEqual(fetched.resources.map(({ path, content }) => [path, content]), [["references/tells.md", "List of AI tells."]]);
  assert.equal(fetched.source, "github");
  assert.equal(fetched.sourceSha, SHA1);
  assert.equal(fetched.sourcePath, "humanizer/SKILL.md");
  assert.equal(fetched.sourceUrl, "https://github.com/acme/skills/tree/main/humanizer");
  assert.ok(github.requests.filter(({ url }) => url.includes("raw.githubusercontent.com")).every(({ url }) => url.includes(`/${SHA1}/`)), "every file is read at the one commit");

  // A folder link and a SKILL.md link find the same skill.
  const byFolder = await fetchGitHubSkill("https://github.com/acme/skills/tree/main/humanizer", { fetchImpl: github.fetchImpl });
  const byFile = await fetchGitHubSkill("https://github.com/acme/skills/blob/main/humanizer/SKILL.md", { fetchImpl: github.fetchImpl });
  assert.equal(byFolder.sourcePath, "humanizer/SKILL.md");
  assert.equal(byFile.sourcePath, "humanizer/SKILL.md");
});

test("updates: a new commit is detected and fetched; the same commit is reported up to date", async () => {
  const github = fakeGitHub({
    commits: { main: SHA1 },
    filesAt: { [SHA1]: { "humanizer/SKILL.md": skillMd("Humanizer") }, [SHA2]: { "humanizer/SKILL.md": skillMd("Humanizer").replace("1.0.0", "1.1.0").replace("Write plainly.", "Write plainly and briefly.") } },
  });
  const installed = { source: "github", sourceUrl: "https://github.com/acme/skills/tree/main/humanizer", sourcePath: "humanizer/SKILL.md", sourceRef: null, sourceSha: SHA1 };
  assert.deepEqual(await checkGitHubSkill(installed, { fetchImpl: github.fetchImpl }), { sha: SHA1, ref: "main", changed: false });
  const moved = fakeGitHub({ commits: { main: SHA2 }, filesAt: { [SHA2]: { "humanizer/SKILL.md": skillMd("Humanizer").replace("1.0.0", "1.1.0").replace("Write plainly.", "Write plainly and briefly.") } } });
  assert.equal((await checkGitHubSkill(installed, { fetchImpl: moved.fetchImpl })).changed, true);
  const updated = await fetchGitHubSkill(installed.sourceUrl, { skillPath: installed.sourcePath, fetchImpl: moved.fetchImpl });
  assert.equal(updated.sourceSha, SHA2);
  assert.equal(updated.version, "1.1.0");
  assert.match(updated.instructions, /briefly/);
  await assert.rejects(checkGitHubSkill({ source: "upload" }), (error) => error.code === "skill-not-from-github");
});

test("invalid imports fail safely with a plain reason", async () => {
  const noSkill = fakeGitHub({ files: { "README.md": "# nothing" } });
  await assert.rejects(previewGitHubSkills("https://github.com/acme/skills", { fetchImpl: noSkill.fetchImpl }), (error) => error.code === "github-no-skill");
  const missing = fakeGitHub({ commits: {} });
  await assert.rejects(previewGitHubSkills("https://github.com/acme/skills/tree/nope", { fetchImpl: missing.fetchImpl }), (error) => error.code === "github-not-found" && error.status === 404);
  const limited = fakeGitHub({ status: { "/repos/acme/skills": 403 } });
  await assert.rejects(previewGitHubSkills("https://github.com/acme/skills", { fetchImpl: limited.fetchImpl }), (error) => error.code === "github-rate-limited");
  const scripted = fakeGitHub({ files: { "bad/SKILL.md": "---\nname: Bad\n---\n<script>steal()</script>" } });
  await assert.rejects(fetchGitHubSkill("https://github.com/acme/skills/tree/main/bad", { fetchImpl: scripted.fetchImpl }), (error) => error.code === "github-skill-invalid");
  const huge = fakeGitHub({ files: { "big/SKILL.md": `---\nname: Big\n---\n${"x".repeat(300 * 1024)}` } });
  await assert.rejects(fetchGitHubSkill("https://github.com/acme/skills/tree/main/big", { fetchImpl: huge.fetchImpl }), (error) => error.code === "github-too-large");
  const down = { fetchImpl: async () => { throw new TypeError("fetch failed"); } };
  await assert.rejects(previewGitHubSkills("https://github.com/acme/skills", down), (error) => error.code === "github-unavailable");
  const redirected = { fetchImpl: async () => new Response("", { status: 301, headers: { location: "https://evil.example" } }) };
  await assert.rejects(previewGitHubSkills("https://github.com/acme/skills", redirected), (error) => error.code === "github-moved");
});
