// Every Build reply is checked the same way before a version is saved (Batch 5, #17 and #18):
//
//   1. A follow-up's targeted edits are applied to the current version (src/build/edits.js); files it does not mention are kept.
//   2. The files are read and checked as before (src/build/artifacts.js extractBuildArtifact), and files the context did not show are kept.
//   3. A web or React project must build into a preview (the same bundling the preview uses). A broken import, a page that links a file that
//      does not exist, or a syntax error is a repairable failure, not a saved version that shows a blank preview.
//   4. A request for something interactive (a cart, filters, a form, search, checkout) must come back with code that can do it: a plain page
//      with no script cannot, so it is sent back once to be fixed.
//
// A failure at any step saves nothing, and the current version stays as it was.

import * as esbuild from "esbuild";
import { PREVIEW_RUNTIME_MARKER, PreviewError, buildPreviewDocument } from "../../frontend/src/build-preview.js";
import { extractBuildArtifact, mergeCarriedFiles } from "./artifacts.js";
import { EDIT_MARKERS, applyBuildEdits } from "./edits.js";

const VALIDATE_TIMEOUT_MS = 15_000;
// What makes a request interactive: words for the things that only work with code.
const INTERACTIVE_REQUEST = /\b(?:cart|basket|checkout|filter(?:s|ing)?|sort(?:ing)?|search(?:able)?|form|sign[- ]?up|log[- ]?in|subscribe|quiz|calculator|to-?do|counter|timer|game|tabs?|carousel|slider|modal|accordion|add to (?:bag|cart))\b/i;
const PLACEHOLDER_TEXT = /\blorem ipsum\b|\bdolor sit amet\b/i;

const invalid = (artifact, code, problem) => ({ status: "invalid", reply: artifact?.reply ?? "", problem, code });
const hasScript = (files) => files.some((file) => /\.(?:m?js|jsx|tsx?)$/i.test(file.path)
  || (/\.html?$/i.test(file.path) && /<script\b(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(String(file.content ?? ""))));

async function previewProblem(artifact) {
  let timer;
  try {
    await Promise.race([
      buildPreviewDocument({ kind: artifact.kind, entry: artifact.entry, files: artifact.files }, { esbuild, loadRuntime: async () => PREVIEW_RUNTIME_MARKER }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new PreviewError("bundling took too long")), VALIDATE_TIMEOUT_MS); }),
    ]);
    return null;
  } catch (error) {
    if (error instanceof PreviewError) return String(error.message || "it could not be bundled").slice(0, 400);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turns a Build reply into a checked artifact (the same shapes as extractBuildArtifact). `base` is the current version
 * ({ kind, entry, files }) on a follow-up, null on a first build; `carry` the files its context did not show; `userText` the person's request.
 */
export async function evaluateBuildReply(text, { cutOff = false, requested = {}, expect = {}, report, base = null, carry = [], userText = "", validate = true } = {}) {
  let source = String(text ?? "");
  let edited = false;
  // Edit markers are never shown to the person as a plain reply: a cut-off edit, or an edit with no project to apply it to, is a failure.
  if (EDIT_MARKERS.test(source)) {
    const prose = source.split(/^<<<(?:PROJECT|FILE|EDIT|DELETE)\b/m)[0].trim();
    if (cutOff) return invalid({ reply: prose }, "cut_off", "The reply was cut off before it finished, so the files were not saved.");
    if (!base || base.kind === "model") return invalid({ reply: prose }, "edit_missing_file", "The reply edits files, but there is no saved web project to edit. Write every file with FILE blocks.");
  }
  if (base && base.kind !== "model" && !cutOff) {
    const applied = applyBuildEdits(source, base);
    if (applied.error) return invalid({ reply: "" }, applied.error.code, applied.error.problem);
    if (!applied.unchanged) { source = applied.text; edited = true; }
  }
  let artifact = extractBuildArtifact(source, { cutOff, requested, expect, ...(report ? { report } : {}) });
  if (artifact.status === "files" && carry.length) artifact = mergeCarriedFiles(artifact, carry);
  if (artifact.status !== "files" || !validate || (artifact.kind !== "web" && artifact.kind !== "react")) return edited && artifact.status === "files" ? { ...artifact, edited } : artifact;

  const placeholder = artifact.files.find((file) => !/\.md$/i.test(file.path) && PLACEHOLDER_TEXT.test(String(file.content ?? "")));
  if (placeholder) return invalid(artifact, "placeholder_content", `${placeholder.path} still has placeholder text (lorem ipsum). Write real, specific content for what the person asked for.`);
  if (INTERACTIVE_REQUEST.test(String(userText)) && !hasScript(artifact.files)) {
    return invalid(artifact, "no_script", "The request needs working interactions (for example a cart, filters or a form), but the project has no JavaScript, so its buttons and controls would do nothing. Add the code that makes every requested interaction work.");
  }
  const problem = await previewProblem(artifact);
  if (problem) return invalid(artifact, "preview_failed", `the preview could not be built: ${problem}`);
  return edited ? { ...artifact, edited } : artifact;
}
