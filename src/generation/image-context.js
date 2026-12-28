// What an image request in a conversation refers to, and what to do with it.
//
// Production, 2026-12: Prism drew a woman repairing a ceramic bowl; "make her wear blue" and then "NO I WANT THE EXACT SAME IMAGE, JUST
// MAKE HER WEAR BLUE" each produced an unrelated new picture. The follow-up never reached the image path as an edit (it names no
// "image"), and when the model called the image tool it sent a text prompt only: the original picture never reached the image model.
//
// Here an image request is sorted into one of:
//   new        a picture from words alone;
//   edit       change something in an existing picture and keep the rest ("make her wear blue", "remove the cup", "make it brighter");
//   variation  another take on an existing picture ("a variation of this", "another version");
//   combine    two or more existing pictures together ("combine these two");
//   revert     show an earlier version again ("go back to the first version"): no generation at all;
// and the picture(s) it means are found among this conversation's images (newest last). The source image itself goes to the image model
// (generation/service.js generateImage referenceImages); a description of it never stands in for it.
// Ask only when it is genuinely unclear which picture is meant (several in the last reply and no ordinal): `ambiguous`.

const LOGO_CORRECTION = /^(?:(?:no|sorry|actually)[,.!]?\s+)?(?:(?:that[’']?s|that is|this is|it[’']?s|you used)\s+(?:the |a )?(?:wrong|incorrect) (?:[\w-]+ )?logo|(?:that |this |the |your )?logo (?:is |looks )(?:wrong|incorrect)|(?:that[’']?s|that is|this is) not (?:our|the|my) logo)[.! ]*$/i;
const SHORT_EDIT = /^(?:please\s+)?(?:fix|change|correct|redo) (?:it|that|this)(?:,? please)?[.! ]*$/i;

// A correction can be separated from its picture by an acknowledgement.
// Never carry arbitrary intervening conversation into an image request.
export function contextualEdit(text, state, history) {
  if (!SHORT_EDIT.test(text.trim()) || state.attached.length || state.lastReplyHasImage) return text;
  const last = state.images.at(-1);
  const index = history.findLastIndex(row => row.id === last?.messageId);
  if (!last || index < 0) return text;
  const turns = history.slice(index+1).filter(row => row.role === "user");
  if (turns.at(-1)?.content === text) turns.pop();
  const prior = turns.at(-1)?.content?.trim() || "";
  return turns.length === 1 && LOGO_CORRECTION.test(prior) ? prior : text;
}

const PRONOUN_TARGET = /\b(?:logo|her|him|them|it|this|that|these|those|she|he|they|the (?:image|picture|photo|drawing|painting|illustration|background|sky|person|woman|man|girl|boy|cat|dog|bowl|cup|table|scene|colors?|lighting|face|hair|shirt|dress|sweater|jacket|clothes))\b/i;
const EDIT_VERB = /^(?:(?:now|ok(?:ay)?|please|can you|could you|would you|just|no[,.!]*|actually[,.]*|and|then)\s+)*(?:make|change|turn|add|remove|delete|erase|replace|put|give|let|edit|fix|recolou?r|colou?r|brighten|darken|lighten|blur|sharpen|crop|zoom|extend|expand|move|swap|dress|paint)\b(?!\s+(?:me|us)\s+(?:a|an|the)?\s*(?:summary|description|caption|list|transcript|translation|report|explanation)\b)/i;
const SAME_IMAGE = /\b(?:same (?:image|picture|photo|one)|exact(?:ly)? (?:the )?same|keep (?:everything|it|the rest)|only (?:change|make|edit)|just (?:change|make|edit|recolou?r)|don'?t change (?:anything )?else|without changing)\b/i;
const VARIATION = /\b(?:variations?|another (?:version|take|one like (?:this|that|it))|more like (?:this|that|it)|similar (?:one|image|picture)|alternate version)\b/i;
const COMBINE = /\b(?:combine|merge|blend|mix|put (?:them|both|these) together|together in one (?:image|picture))\b/i;
const REVERT = /\b(?:go back to|revert to|undo|back to the (?:first|original|previous|earlier)|show (?:me )?the (?:first|original|previous|earlier) (?:version|one|image))\b/i;
// A request that describes a whole new picture: "create an image of a lighthouse", "draw me a cat".
const FRESH_SUBJECT = /\b(?:create|generate|draw|make|render|produce|paint)\s+(?:me\s+)?(?:a|an|another|some|a new|new)\s+(?:new\s+)?(?:image|picture|photo|drawing|painting|illustration|artwork)\s+(?:of|showing|with|where)\b/i;
// Asking about a picture, or for text from it, is a chat request: "describe this photo", "what is in this image?", "write a caption".
const TEXT_TASK = /\b(?:describe|description|summari[sz]e|summary|explain|caption|transcribe|translate|extract|identify|analy[sz]e|tell me|what(?:'s| is| are| does)|who(?:'s| is)|read (?:the|this|it)|write|text (?:in|from|on))\b/i;
const NEW_EXPLICIT = /\b(?:new|different|separate|fresh)\s+(?:image|picture|photo|drawing|one)\b|\bfrom scratch\b/i;

const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4, "5th": 5 };

/** Which of `images` (oldest first) a request points at, by ordinal, "original", "previous" or "last"; null when it names none. */
export function referencedIndex(text, images) {
  const value = String(text ?? "").toLowerCase();
  const ordinal = value.match(/\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\s+(?:image|picture|photo|one|version)\b/);
  if (ordinal) {
    const index = ORDINALS[ordinal[1]] - 1;
    return index < images.length ? index : -1;
  }
  const numbered = value.match(/\b(?:image|picture|photo|version|number|no\.?)\s*#?(\d{1,2})\b/);
  if (numbered) {
    const index = Number(numbered[1]) - 1;
    return index >= 0 && index < images.length ? index : -1;
  }
  if (/\b(?:the )?original\b/.test(value)) return rootIndex(images.length - 1, images);
  if (/\b(?:previous|last|latest|most recent|that|this)\s+(?:image|picture|photo|one|version)\b/.test(value)) return images.length - 1;
  return null;
}

// The first version of the most recent image's line: follow parent links back while they stay inside this conversation.
function rootIndex(index, images) {
  let current = index;
  const byId = new Map(images.map((image, position) => [image.id, position]));
  for (let guard = 0; guard < images.length && current >= 0; guard += 1) {
    const parent = images[current]?.parentAttachmentId;
    if (!parent || !byId.has(parent)) break;
    current = byId.get(parent);
  }
  return current;
}

/**
 * Sorts an image request and finds its source picture(s).
 *   images: this conversation's images, oldest first: { id, messageId, kind, parentAttachmentId }.
 *   attached: images attached to this very message (they are the sources when present).
 * Returns { mode, sources: [image], ambiguous?: { count }, missing?: true }.
 */
export function resolveImageRequest(text, { images = [], attached = [] } = {}) {
  const value = String(text ?? "").trim();
  const pool = attached.length ? attached : images;
  if (!pool.length) return { mode: "new", sources: [] };
  if (!attached.length && (FRESH_SUBJECT.test(value) || NEW_EXPLICIT.test(value)) && !SAME_IMAGE.test(value)) return { mode: "new", sources: [] };
  if (TEXT_TASK.test(value) && !SAME_IMAGE.test(value)) return { mode: "new", sources: [] };
  let mode = null;
  if (REVERT.test(value)) mode = "revert";
  else if (COMBINE.test(value)) mode = "combine";
  else if (VARIATION.test(value)) mode = "variation";
  else if (LOGO_CORRECTION.test(value) || SAME_IMAGE.test(value) || EDIT_VERB.test(value)) mode = "edit";
  if (!mode) return { mode: "new", sources: [] };
  // An edit needs something to point at: a pronoun, "the background", an ordinal, an attached image, or "same image".
  if (mode === "edit" && !attached.length && !SAME_IMAGE.test(value) && !PRONOUN_TARGET.test(value) && referencedIndex(value, pool) === null) return { mode: "new", sources: [] };
  if (mode === "combine") {
    const sources = attached.length >= 2 ? attached : pool.slice(-2);
    return sources.length >= 2 ? { mode, sources } : { mode, sources, missing: true };
  }
  const index = referencedIndex(value, pool);
  if (index === -1) return { mode, sources: [], missing: true };
  if (mode === "revert") {
    const target = index ?? rootIndex(pool.length - 1, pool);
    return { mode, sources: [pool[target]] };
  }
  if (index !== null) return { mode, sources: [pool[index]] };
  // No ordinal: the most recent picture, unless the most recent reply had several (a set of variations): then it is genuinely unclear.
  const latest = pool[pool.length - 1];
  const sameReply = pool.filter((image) => image.messageId && image.messageId === latest.messageId);
  if (!attached.length && sameReply.length > 1) return { mode, sources: [], ambiguous: { count: sameReply.length } };
  return { mode, sources: [latest] };
}

/**
 * Is this message about a picture already in the conversation? Used before the general chat turn, so "make her wear blue" right after
 * an image is an image edit, not a chat reply or a new picture.
 */
// Words that are about a picture, whatever came just before: "make it shorter" after a text reply is about the text, while "make her
// wear blue" or "change the background" is about a picture.
const VISUAL = /\b(?:logo|image|picture|photo|drawing|painting|illustration|version|wear(?:s|ing)?|outfit|colou?r(?:s|ed)?|red|blue|green|yellow|purple|pink|orange|black|white|background|sky|brighter|darker|lighting|pose|realistic|cartoon|style)\b/i;

export function isImageFollowUp(text, { images = [], attached = [], lastReplyHasImage = false } = {}) {
  if (!images.length && !attached.length) return false;
  const value = String(text ?? "").trim();
  if (!value || value.length > 600 || (/\?\s*$/.test(value) && !EDIT_VERB.test(value))) return false;
  if (!attached.length && !lastReplyHasImage && !VISUAL.test(value) && !SAME_IMAGE.test(value) && !REVERT.test(value) && !COMBINE.test(value)) return false;
  const resolved = resolveImageRequest(value, { images, attached });
  return resolved.mode !== "new";
}

// Words for each operation, kept for the prompt sent with the source picture(s). The person's own instruction is used as written.
const PRESERVE = "Keep everything else exactly as it is in the source image: the same person or subject (identity, face, facial features, expression, hairstyle), the same pose and activity, the same objects, the same background, lighting, colours that were not mentioned, camera angle, framing and overall style. Do not add or remove anything that was not asked for.";

/** The prompt for an operation on source image(s). `instruction` is the person's request; `subject` is the source's own prompt. */
export function composeEditPrompt(mode, instruction, { subject = "" } = {}) {
  const ask = String(instruction ?? "").trim().replace(/\s+/g, " ").slice(0, 1200);
  if (mode === "variation") return `Create a variation of the provided image: the same subject, setting and style, with natural small differences in composition and detail.${ask ? ` Guidance: ${ask}.` : ""}`;
  if (mode === "combine") return `Combine the provided images into one coherent picture. ${ask ? `As requested: ${ask}.` : ""} Keep each source's subject recognisable, with consistent lighting and perspective.`;
  return `Edit the provided image. Make only this change: ${ask}. ${PRESERVE}${subject ? ` (The source image was created from: ${String(subject).slice(0, 300)}.)` : ""}`;
}

/**
 * What each image model can do with source images, as wired here (generation/service.js sends source images as input references):
 * reference-guided edits, variations and (with more than one input) combinations. None of them takes a mask, so there is no true
 * inpainting or outpainting: an edit is regenerated with the source as its reference, and untouched pixels are not guaranteed to be
 * identical. The chat path says so rather than claim a pixel-exact edit.
 */
export function imageCapabilities(model) {
  const maxReferences = model?.maxReferences ?? 0;
  return {
    textToImage: true,
    edit: maxReferences >= 1,
    variation: maxReferences >= 1,
    combine: maxReferences >= 2,
    maxReferences,
    masks: false,
    inpainting: false,
    outpainting: false,
    pixelExact: false,
  };
}
