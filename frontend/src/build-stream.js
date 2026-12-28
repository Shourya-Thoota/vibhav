// What Build shows while Tecton writes (src/build/artifacts.js has the file protocol): the reply so far, labelled as a draft, and one line
// per file being drafted, never the raw files. The saved reply comes from the server already without them.
//
// 2026-11-23: nothing here says a file was made or saved. The model's own summary is written before its files are checked, so it is shown
// under a "Draft, not saved yet" label (it used to stream as a finished build, beside "Wrote model.json", even when the files were then
// refused). The server's checked reply replaces this view when the turn ends and says what was actually saved.

const PROJECT_LINE = /^<<<PROJECT[^\n]*>>>[ \t]*\n?/gm;
// A follow-up's targeted edits (Batch 5): an EDIT block is shown as "Editing <path>…", a DELETE line as "Removing <path>".
const FILE_OPEN = /^<<<(FILE|EDIT)\s+path="([^"]{1,160})">>>[ \t]*$/m;
const CLOSE = { FILE: /^<<<END FILE>>>[ \t]*$/m, EDIT: /^<<<END EDIT>>>[ \t]*$/m };
const DELETE_LINE = /^<<<DELETE\s+path="([^"]{1,160})">>>[ \t]*$/gm;
export const BUILD_DRAFT_LABEL = "_Draft, not saved yet._";

/** The streamed text as a labelled draft: its words, "Drafting <path>…" for the file being written, "Drafted <path>" once it ended. */
export function visibleBuildStream(text) {
  let rest = String(text ?? "").replace(PROJECT_LINE, "").replace(DELETE_LINE, (line, path) => `\n_Removing ${path}_\n`);
  let out = "";
  let files = 0;
  let open = false;
  for (;;) {
    const opened = rest.match(FILE_OPEN);
    if (!opened) {
      // A marker still arriving at the very end ("<<<FI") is held back rather than shown.
      out += rest.replace(/<<<[^\n]*$/, "");
      break;
    }
    out += rest.slice(0, opened.index);
    files += 1;
    const after = rest.slice(opened.index + opened[0].length);
    const close = after.match(CLOSE[opened[1]]);
    const editing = opened[1] === "EDIT";
    if (!close) { out += `\n_${editing ? "Editing" : "Drafting"} ${opened[2]}…_\n`; open = true; break; }
    out += `\n_${editing ? "Edited" : "Drafted"} ${opened[2]}_\n`;
    rest = after.slice(close.index + close[0].length);
  }
  const words = out.replace(/\n{3,}/g, "\n\n").trim();
  const checking = files > 0 && !open ? "\n\n_Checking the files before saving…_" : "";
  return words ? `${BUILD_DRAFT_LABEL}\n\n${words}${checking}` : "_Working on the project…_";
}
