// Targeted edits for Build follow-ups (Batch 5, #18).
//
// Before this, every follow-up had to write back every file it was shown, changed or not. A small change to a real project (a store with
// products, a cart and styles) then had to fit the whole project into one reply: it ran into the reply's length limit, was cut off, failed
// its one repair the same way, and the person saw an error for a one-line change. Now a follow-up changes only what it needs:
//
//   <<<EDIT path="app.js">>>
//   <<<FIND>>>
//   (text copied exactly from the current file)
//   <<<REPLACE>>>
//   (what replaces it)
//   <<<END EDIT>>>
//
// An EDIT can hold several FIND/REPLACE pairs, applied in order. <<<FILE ...>>> still writes a whole file (new, or mostly rewritten), and
// <<<DELETE path="old.css">>> removes one. Every file the reply does not mention is kept exactly as it was, so a follow-up never drops
// working code it did not touch. The result is turned back into the ordinary whole-project form, so the same checks as a new build
// (src/build/artifacts.js extractBuildArtifact) decide whether it can be saved, and a failed edit keeps the current version.

const PROJECT_LINE = /^<<<PROJECT\s+kind="([a-z]+)"\s+entry="([^"]+)">>>[ \t]*$/m;
const BLOCK = /^<<<(FILE|EDIT)\s+path="([^"]+)">>>[ \t]*\r?\n([\s\S]*?)^<<<END \1>>>[ \t]*$/gm;
const DELETE_LINE = /^<<<DELETE\s+path="([^"]+)">>>[ \t]*$/gm;
const OPENERS = /^<<<(?:FILE|EDIT)\s+path="([^"]+)">>>/gm;
const PAIR = /^<<<FIND>>>[ \t]*\r?\n([\s\S]*?)^<<<REPLACE>>>[ \t]*\r?\n([\s\S]*?)(?=^<<<FIND>>>|$(?![\s\S]))/gm;

export const EDIT_MARKERS = /^<<<(?:EDIT|DELETE)\s+path="/m;

const fail = (code, problem) => ({ error: { code, problem } });
const trimEnd = (text) => text.replace(/\r?\n$/, "");
const looseLines = (text) => text.split(/\r?\n/).map((line) => line.replace(/[ \t]+$/, "")).join("\n");

/** Replaces `find` in `content` once. Exact first; then ignoring trailing spaces and line endings. Returns null when it is not there once. */
export function replaceOnce(content, find, replace) {
  if (!find) return null;
  const exact = content.split(find).length - 1;
  if (exact === 1) return content.replace(find, () => replace);
  if (exact > 1) return null;
  const looseContent = looseLines(content);
  const looseFind = looseLines(find);
  if (looseContent.split(looseFind).length - 1 !== 1) return null;
  return looseContent.replace(looseFind, () => replace);
}

/**
 * Applies a follow-up reply to the current project. `base` is { kind, entry, files: [{ path, content }] } (the current version's source and
 * derived files; never the server-generated ones). Returns:
 *   { text }            the reply in whole-project form (prose, then a PROJECT line and every file), ready for extractBuildArtifact
 *   { text, unchanged } the reply had no project markers at all (a question or an explanation): text is the reply as it was
 *   { error }           { code, problem }: an EDIT whose FIND text is not in the file exactly once, an edit or delete of a file that does not
 *                        exist, or an EDIT that was cut off. Nothing is applied.
 */
export function applyBuildEdits(text, base) {
  const raw = String(text ?? "");
  const hasMarkers = /^<<<(?:PROJECT|FILE|EDIT|DELETE)\b/m.test(raw);
  if (!hasMarkers || !base?.files) return { text: raw, unchanged: true };

  // A block that was opened and never closed is a cut-off reply: say so rather than apply half of it.
  const opened = [...raw.matchAll(OPENERS)].length;
  const closed = [...raw.matchAll(BLOCK)].length;
  if (opened !== closed) {
    const edits = [...raw.matchAll(/^<<<EDIT\s+path="([^"]+)">>>/gm)].length;
    const editsClosed = [...raw.matchAll(/^<<<END EDIT>>>/gm)].length;
    // An unclosed FILE is left to extractBuildArtifact, which reports it the usual way.
    if (edits !== editsClosed) return fail("unterminated_edit", "An edit block was not finished (it has no <<<END EDIT>>> line).");
  }

  const files = new Map(base.files.map((file) => [file.path, String(file.content ?? "")]));
  const lowerToPath = () => new Map([...files.keys()].map((path) => [path.toLowerCase(), path]));
  const project = raw.match(PROJECT_LINE);
  let prose = raw.replace(PROJECT_LINE, "");

  for (const match of raw.matchAll(DELETE_LINE)) {
    const path = lowerToPath().get(match[1].toLowerCase());
    if (!path) return fail("edit_missing_file", `The reply deletes ${match[1]}, which is not a file of the project.`);
    files.delete(path);
    prose = prose.replace(match[0], "");
  }
  for (const match of raw.matchAll(BLOCK)) {
    const [whole, type, rawPath, body] = match;
    prose = prose.replace(whole, "");
    if (type === "FILE") {
      const existing = lowerToPath().get(rawPath.toLowerCase());
      if (existing && existing !== rawPath) files.delete(existing);
      files.set(rawPath, trimEnd(body));
      continue;
    }
    const path = lowerToPath().get(rawPath.toLowerCase());
    if (!path) return fail("edit_missing_file", `The reply edits ${rawPath}, which is not a file of the project. Write it with a FILE block instead.`);
    const pairs = [...body.matchAll(PAIR)];
    if (!pairs.length) return fail("edit_mismatch", `The edit to ${path} has no <<<FIND>>> and <<<REPLACE>>> pair.`);
    let content = files.get(path);
    for (const [, find, replace] of pairs) {
      const next = replaceOnce(content, trimEnd(find), trimEnd(replace));
      if (next === null) {
        const preview = trimEnd(find).split("\n")[0].slice(0, 80);
        return fail("edit_mismatch", `In ${path}, the text to replace (starting "${preview}") is not in the current file exactly once. Copy it exactly from the current file, or write the whole file with a FILE block.`);
      }
      content = next;
    }
    files.set(path, content);
  }

  const kind = project?.[1] ?? base.kind;
  const entry = project?.[2] ?? base.entry;
  const blocks = [...files.entries()].map(([path, content]) => `<<<FILE path="${path}">>>\n${content}\n<<<END FILE>>>`);
  return { text: `${prose.trim()}\n\n<<<PROJECT kind="${kind}" entry="${entry}">>>\n${blocks.join("\n")}\n` };
}
