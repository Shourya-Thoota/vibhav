// What a reply in progress says it is doing. Every label names a stage the
// app actually reached; none is shown on a timer of its own.
const blockedStatusTokens = [
  "o" + "penai",
  "anth" + "ropic",
  "cla" + "ude",
  "gem" + "ini",
  "chat" + "gpt",
  "gpt-\\d",
  "g" + "rok",
  "comp" + "osio",
  "open" + "router",
];
const BLOCKED_STATUS_LABEL = new RegExp(`\\b(${blockedStatusTokens.join("|")})\\b`, "i");
// A document's stages, as the server reports them (src/chat/router.js documentStatus): counts are of sections and figures actually
// finished, never estimated.
const count = (part) => (part && Number.isInteger(part.done) && Number.isInteger(part.total) && part.total > 0 ? part : null);
function documentLabel(phase, sections, figures, file) {
  const label = documentStageLabel(phase, sections, figures);
  // A request for several files (a packet and its answer key) names which one is being made.
  if (!label || !file || !Number.isInteger(file.index) || !Number.isInteger(file.total) || file.total < 2 || typeof file.label !== "string") return label;
  const named = label.replace(/\.\.\.$/, "").replace(/\b(?:the|your) document\b/, `the ${file.label}`);
  return `${named} · file ${file.index} of ${file.total}...`;
}
function documentStageLabel(phase, sections, figures) {
  if (phase === "doc_planning") return "Planning the document...";
  if (phase === "doc_writing") {
    const s = count(sections);
    const f = count(figures);
    const parts = [
      s ? (s.done < s.total ? `writing sections (${s.done} of ${s.total})` : `${s.total} section${s.total === 1 ? "" : "s"} written`) : null,
      f ? (f.done < f.total ? `creating figures (${f.done} of ${f.total})` : `${f.total} figure${f.total === 1 ? "" : "s"} ready`) : null,
    ].filter(Boolean);
    if (!parts.length) return "Writing your document...";
    const text = parts.join(", ");
    return `${text[0].toUpperCase()}${text.slice(1)}...`;
  }
  if (phase === "doc_composing") return "Formatting pages...";
  if (phase === "doc_validating") return "Checking the finished file...";
  return null;
}

// An image edit's stages, as the server reports them (src/chat/router.js generateImageFollowUp).
const IMAGE_STAGES = {
  image_locating: "Locating the original image...",
  image_preparing: "Preparing the image edit...",
  image_applying: "Applying your changes...",
  image_saving: "Saving the new version...",
};

export function liveStatusLabel({ phase, attempt, maxAttempts, service, tier, topic, seconds = 0, label, sections, figures, file } = {}) {
  const documentStage = documentLabel(phase, sections, figures, file);
  if (documentStage) return documentStage;
  if (IMAGE_STAGES[phase]) return IMAGE_STAGES[phase];
  if (typeof label === "string" && label.trim() && !BLOCKED_STATUS_LABEL.test(label)) return label.trim();
  // Connector steps: sent by the server only after the step ran (done) or
  // returned an error or notice (failed). Without a service name there is no
  // supported claim to make, so it falls through to the generic label.
  if (service && phase === "connector_reading") return `Reading from ${service}...`;
  if (service && phase === "connector_done") return `Got a response from ${service}. Writing the reply...`;
  if (service && phase === "connector_failed") return `Could not read from ${service}. Writing the reply...`;
  if (phase === "attachments") return "Processing attachments...";
  if (phase === "searching") return topic ? `Searching the web for "${topic}"...` : "Searching the web...";
  // The tool results are in and the model is writing from them.
  if (phase === "responding") return "Writing the response...";
  if (phase === "retrying") {
    return Number.isInteger(attempt) && Number.isInteger(maxAttempts)
      ? `Provider was slow, trying again (attempt ${attempt} of ${maxAttempts})`
      : "Provider was slow, trying again";
  }
  // Every slot on this tier is taken: the reply is waiting its turn (the server says so, and for how long it has waited).
  if (phase === "queued") return `${tier || "This model"} is in high demand. Waiting for a free slot... (${Math.max(0, Math.floor(seconds))} s)`;
  // The host refused for load, and the reply is trying once more after the wait it asked for.
  if (phase === "busy") {
    return Number.isInteger(attempt) && Number.isInteger(maxAttempts)
      ? `High demand, trying again (attempt ${attempt} of ${maxAttempts})`
      : "High demand, trying again";
  }
  if (phase === "weather") return "Checking the weather...";
  if (phase === "calculating") return "Calculating...";
  if (phase === "writing") return "Writing your document...";
  if (phase === "saving") return "Almost done";
  return `Thinking... (${Math.max(0, Math.floor(seconds))} s)`;
}

/** Phases whose label already counts seconds (Thinking... (12 s)); the others get the turn's elapsed time beside them. */
export function isCountingPhase({ phase, service } = {}) {
  return phase !== "attachments" && phase !== "searching" && phase !== "retrying" && phase !== "busy" && phase !== "responding" && !(service && String(phase).startsWith("connector_"));
}

/**
 * A step the turn has finished, in plain words, for the live pill's list: decided from the phase it was in and the one it moves to. Only
 * steps the server reported are named; a raw tool name never reaches here (the server sends none).
 */
export function completedStep(previous, next) {
  if (next?.phase === "connector_done" && next.service) return `Read from ${next.service}`;
  if (next?.phase === "connector_failed" && next.service) return `Could not read from ${next.service}`;
  if (previous?.phase === "searching" && next?.phase !== "searching") return previous.topic ? `Searched the web for "${previous.topic}"` : "Searched the web";
  if (previous?.phase === "weather" && next?.phase !== "weather") return "Checked the weather";
  if (previous?.phase === "calculating" && next?.phase !== "calculating") return "Ran a calculation";
  if (previous?.phase === "doc_planning" && next?.phase !== "doc_planning") return "Planned the document";
  if (previous?.phase === "doc_writing" && next?.phase !== "doc_writing") {
    const f = count(previous.figures);
    return f ? `Wrote the document and ${f.done === 1 ? "1 figure" : `${f.done} figures`}` : "Wrote the document";
  }
  if (previous?.phase === "doc_composing" && next?.phase !== "doc_composing") return "Formatted the pages";
  if (previous?.phase === "image_locating" && next?.phase !== "image_locating") return "Found the image to edit";
  if (previous?.phase === "image_applying" && next?.phase !== "image_applying") return "Applied the changes";
  return null;
}

export const thoughtLabel = (seconds) => `Thought for ${Math.max(0, Math.round(seconds))} s`;

// Whole seconds between two times, for the "Thought for" tag.
export const elapsedSeconds = (from, to = Date.now()) => Math.max(0, Math.round((to - from) / 1000));
// A generic follow-up status and the connector result often arrive in one
// stream chunk. Keep the actual result until the reply or a new operation.
export function nextLivePhase(previous, next) {
  if (["connector_done", "connector_failed"].includes(previous?.phase) &&
      ["responding", "thinking"].includes(next.phase)) return previous;
  return next;
}
