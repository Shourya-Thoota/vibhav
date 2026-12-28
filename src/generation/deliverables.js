// What files one document request asks for (the chat's document path, chat/router.js generateDocumentDeliverables).
//
// Most requests are one file. A request can also ask for a separate answer key: "a review packet ... plus a separate teacher answer key".
// That is two deliverables made in order: the packet first (written as a student copy, so its questions are structured and carry no
// answers), then the key from the packet's own plan, so the key grades exactly the questions that were delivered. Each file keeps every
// gate of a single document (its own allowance check and charge, content rules, validation); pictures are only ever made for the packet.
//
// Wording only decides what was asked for, never what is allowed: images, search and storage are still decided by their own policies.

const KEY = String.raw`(?:answer\s+key|teacher(?:'s)?\s+(?:answer\s+)?(?:key|copy|version|edition)|marking\s+(?:guide|scheme)|mark\s+scheme|solutions?\s+(?:sheet|key|guide))`;
const FORMAT_WORD = String.raw`(?:docx|word|pdf|markdown|md|txt|html|pptx)`;
const FORMATS = { docx: "docx", word: "docx", pdf: "pdf", markdown: "md", md: "md", txt: "txt", html: "html", pptx: "pptx" };

// The key is its own file: "separate/second/another key", "key as a separate file", "plus/as well as/along with a key".
const SEPARATE_KEY = new RegExp([
  String.raw`\b(?:separate|second|another|own|standalone|distinct)\s+(?:(?:[\w'-]+)\s+){0,3}?${KEY}`,
  String.raw`${KEY}\s+(?:[\w'-]+\s+){0,3}?(?:as\s+(?:a|its\s+own)\s+(?:separate\s+)?(?:file|document|docx|pdf)|in\s+a\s+separate|separately)`,
  String.raw`\b(?:plus|as\s+well\s+as|along\s+with|and\s+also|together\s+with)\s+(?:an?\s+|the\s+)?(?:(?:[\w'-]+)\s+){0,3}?${KEY}`,
].join("|"), "gi");

// The same thing said without the word "key": "Put all answers in a separate editable Word document", "Deliver the solutions in a separate
// file", "a separate document with the answers". Only for a request that makes something with questions: "put the proposed solutions in a
// separate document" in a report is not an answer key.
const OTHER_FILE = String.raw`(?:an?\s+|its\s+own\s+|their\s+own\s+)?(?:separate|second|different|another|own|standalone|distinct),?\s+(?:(?:editable|new|printable|downloadable|microsoft|google|teacher),?\s+){0,3}(?:(?:${FORMAT_WORD})(?:\s+(?:doc|docs|document|file))?|doc|docs|document|file)\b`;
// Up to eight words of the same sentence, never past another mention of the answers: the nearest mention is the one that is placed.
const BETWEEN = String.raw`(?:(?!answers\b|solutions\b)[\w'’-]+,?\s+){0,8}?`;
const SEPARATE_ANSWERS = new RegExp([
  String.raw`\b(?:answers|solutions),?\s+${BETWEEN}(?:in|into|as|on|to)\s+(?<placed>${OTHER_FILE})`,
  String.raw`\b(?<holding>${OTHER_FILE})\s+(?:with|containing|for|of|that\s+(?:has|contains|includes|lists))\s+(?:all\s+)?(?:of\s+)?(?:the\s+|its\s+)?(?:correct\s+)?(?:answers|solutions)\b`,
].join("|"), "gi");
// "Do not include answers in the worksheet. Put them in a separate document": "them" is the answers just kept out of the worksheet.
const KEPT_OUT = String.raw`\b(?:don['’]t|do\s+not|never|no|without|omit|exclude|leave|keep)\b[^.!?;\n]{0,60}\b(?:answers|solutions|${KEY})\b[^.!?;\n]{0,60}`;
const KEPT_OUT_THEN_PLACED = new RegExp(String.raw`${KEPT_OUT}[.!?;,\n]?\s*(?:(?:and|but|then|instead),?\s+)?(?:please\s+)?(?:put|place|provide|deliver|save|write|return|give\s+me|send)\s+(?:them|it|those|these)\s+(?:all\s+)?(?:in|into|as|on|to)\s+(?<placed>${OTHER_FILE})`, "gi");
// "Return two Word documents: the worksheet and an answer key." Files the person already has ("my two documents") are not a request for two.
const TWO_FILES = new RegExp(String.raw`(?<!\b(?:my|our|your|the|these|those|both|from|using|attached|uploaded|existing)\s+)\b(?:two|2)\s+(?:(?:separate|different|editable|new|printable|downloadable|microsoft),?\s+){0,3}(?<placed>(?:${FORMAT_WORD})\s+(?:docs|documents|files)|docs|documents|files)\b`, "gi");
const ANSWERS = new RegExp(String.raw`\b(?:answers|solutions|${KEY})\b`, "i");
const ANSWERS_INSIDE = /\b(?:answers|solutions|answer\s+key)\s+(?:[\w'’-]+\s+){0,3}?(?:at\s+the\s+(?:end|bottom|back)|on\s+the\s+last\s+page|below|in\s+each|inside\s+each)\b/i;

// A refusal counts only in the clause that names the other file. "Do not include answers in the worksheet, put the answers in a separate
// document" restricts the worksheet and still asks for the key (production, 2026-12-15: any "do not ... answers" cancelled the key).
const ACTION = String.raw`(?:put|place|provide|give|deliver|make|create|generate|produce|return|include|write|save|send|list|add|keep|move|export|prepare|supply|attach)`;
const CLAUSE_BREAK = new RegExp(String.raw`[.!?;:\n]+\s+|\n|,?\s+\bbut\s+|(?:,|\s[–—-]|\s(?:and|then))\s+(?:(?:and|then|instead|just|please|also|rather),?\s+)*(?=${ACTION}\b)`, "gi");
const REFUSAL = /\b(?:don['’]t|do\s+not|doesn['’]t|does\s+not|shouldn['’]t|should\s+not|mustn['’]t|must\s+not|not|never|no|without|omit|exclude|skip|avoid|rather\s+than|instead\s+of)\b/i;
const REFUSED_AFTER = /^[^.!?;,\n]{0,40}?\b(?:(?:is|are)\s+not|isn['’]t|aren['’]t|not)\s+(?:needed|necessary|required|wanted)\b/i;

function refused(request, start, end) {
  const mention = request.slice(0, end);
  let clause = 0;
  for (const point of mention.matchAll(CLAUSE_BREAK)) clause = point.index + point[0].length;
  // The clause that names the file, up to the file. "not only ... but" never reaches here: "but" starts its own clause.
  return REFUSAL.test(mention.slice(clause)) || REFUSED_AFTER.test(request.slice(end));
}

// Where the request sends its answers: { file } when it asks for them in another file, { declined: true } when it refuses that file. The
// last mention decides, as a person correcting themselves would expect.
function answersFile(request) {
  const mentions = [...request.matchAll(SEPARATE_KEY)].map((match) => ({ match, file: "" }));
  if (HAS_QUESTIONS.test(request) && !ANSWERS_FOR_EXISTING.test(request)) {
    for (const pattern of [SEPARATE_ANSWERS, KEPT_OUT_THEN_PLACED]) {
      for (const match of request.matchAll(pattern)) mentions.push({ match, file: match.groups.placed || match.groups.holding || "" });
    }
    if (ANSWERS.test(request) && !ANSWERS_INSIDE.test(request)) for (const match of request.matchAll(TWO_FILES)) mentions.push({ match, file: match.groups.placed });
  }
  if (!mentions.length) return null;
  const end = ({ match }) => match.index + match[0].length;
  const last = mentions.reduce((latest, mention) => (end(mention) >= end(latest) ? mention : latest));
  return refused(request, last.match.index, end(last)) ? { declined: true } : { file: last.file };
}

const HAS_QUESTIONS = /\b(?:worksheets?|quiz(?:zes)?|tests?|exams?|assessments?|homework|exercises?|problem\s+sets?|study\s+guides?|review\s+(?:packets?|sheets?)|(?:multiple[- ]choice|short[- ]answer|true[-/ ](?:or[- ])?false|practice|review|math|word|comprehension)\s+(?:questions|problems))\b/i;
const ANSWERS_FOR_EXISTING = /\b(?:answers|solutions)\s+(?:for|to|of|from)\s+(?:(?:my|our|your|that)\s|(?:the|this)\s+(?:previous|last|earlier|existing|above|same|current|first|uploaded|attached)\b)/i;

// A key asked for an existing document ("a separate answer key for the previous packet") is one file: the key itself.
const KEY_FOR_EXISTING = new RegExp(String.raw`${KEY}\s+(?:(?:docx|word|pdf|file|document)\s+)?(?:for|to|of|that\s+(?:goes\s+with|matches))\s+(?:(?:my|our|your|that)\s|(?:the|this)\s+(?:previous|last|earlier|existing|above|same|current|first|uploaded|attached)\b)`, "i");

/**
 * The files a document request asks for, in the order they are made.
 * Returns [{ id: "main", format, audience: null|"student", pictures: null }, { id: "key", format, audience: "teacher", pictures: 0, from: "main" }?].
 * `pictures: null` means "as the request says" (illustrated-request.js requestedPictures); the key never makes pictures.
 */
export function planDeliverables(text, format) {
  const request = String(text ?? "");
  const main = { id: "main", format, audience: null, pictures: null };
  const answers = KEY_FOR_EXISTING.test(request) ? null : answersFile(request);
  if (!answers || answers.declined) return [main];
  const named = request.match(new RegExp(String.raw`\b(${FORMAT_WORD})\s+(?:[\w'-]+\s+){0,2}?${KEY}|${KEY}\s+(?:as|in)\s+(?:an?\s+)?(${FORMAT_WORD})\b`, "i"));
  const answersFormat = answers.file.match(new RegExp(String.raw`\b${FORMAT_WORD}\b`, "i"))?.[0];
  const keyFormat = FORMATS[(named?.[1] || named?.[2] || answersFormat || "").toLowerCase()] || format;
  return [{ ...main, audience: "student" }, { id: "key", format: keyFormat, audience: "teacher", pictures: 0, from: "main" }];
}

// Looser than the planner on purpose: the answers and another file in one sentence, or answers given "separately".
const MAYBE_SEPARATE = new RegExp([
  String.raw`\b(?:answers|solutions|${KEY})\b[^.!?;\n]{0,80}\b(?:(?:separate|second|another|different|standalone)\b[^.!?;\n]{0,40}\b(?:${FORMAT_WORD}|docs?|documents?|files?|downloads?|attachments?)|separately)\b`,
  String.raw`\b(?:separate|second|another|different|standalone)\b[^.!?;\n]{0,40}\b(?:${FORMAT_WORD}|docs?|documents?|files?|downloads?|attachments?)\b[^.!?;\n]{0,80}\b(?:answers|solutions|${KEY})\b`,
].join("|"), "gi");

/**
 * True when a one-file plan may have missed a request for separate answers, so the reply can say that no key was made. Never when the person
 * declined a separate file, or when the file being made is itself the answers to existing work.
 */
export function mayHaveMissedKey(text) {
  const request = String(text ?? "");
  if (!HAS_QUESTIONS.test(request) || KEY_FOR_EXISTING.test(request) || ANSWERS_FOR_EXISTING.test(request) || answersFile(request)) return false;
  const last = [...request.matchAll(MAYBE_SEPARATE)].at(-1);
  return Boolean(last) && !refused(request, last.index, last.index + last[0].length);
}

/** How the reply names a file it made, and one it could not. */
export const DELIVERABLE_LABEL = Object.freeze({ main: "document", key: "answer key" });
