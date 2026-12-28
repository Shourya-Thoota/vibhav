// A model draft is never a delivery receipt. File replies, approval cards and
// committed Build revisions have separate server-owned response paths.
const actionRequest = /\b(?:fix|change|redo|edit|logo|draw|render|generate|download|attach|export|upload|send|email|deliver|schedule|book|publish|deploy|delete|rename|save|run|execute|install|connect|commit|push|build|update|post|submit|create|do it|go ahead)\b/i;
const completion = /(?:^|[.!?\n]\s*)(?:sure[,! ]+|okay[,! ]+)?(?:all set|done|completed|fixed|sent|delivered|uploaded|saved|deployed|published|successfully updated|it['’]s ready)(?:\s|[.!,:—-]|$)/i;
const assertion = /\b(?:i|we)(?:['’](?:ve|ll|m|re)| have| will| am| are)?\s+(?:(?:just|already|successfully|now|going to)\s+){0,3}(?:made the changes|sent|emailed|delivered|uploaded|published|deployed|committed|pushed|scheduled|booked|installed|executed|deleted|submitted|attached|exported|ran (?:the|your) (?:tool|tests?|code)|(?:saved|updated|created|edited|modified|fixed|changed|generated|rendered|built|replaced|regenerated|finished|corrected)\b[^.!?\n]{0,70}\b(?:it|that|image|photo|picture|logo|document|file|attachment|project|build|app|website|email|event|calendar|spreadsheet|slides?|presentation|pdf|docx|pptx|xlsx))\b/i;
const passive = /\b(?:image|logo|picture|photo|document|file|project|build|email|message|upload|event|appointment|post|changes?)\s+(?:(?:is|was|were|has been|have been|successfully|now)\s+){0,3}(?:attached|ready|fixed|updated|generated|edited|saved|sent|delivered|uploaded|published|scheduled|booked|deployed|completed)\b/i;
const promise = /\b(?:i['’]ll|i will|i['’]m|i am|let me)\s+(?:now |just )?(?:fix|correct|edit|chang|generat|creat|upload|send|render|deploy|attach|export|replac|regenerat)\w*\b[^.!?\n]{0,70}\b(?:it|that|image|picture|logo|photo|document|file|email|project|pdf|docx)\b/i;
const phantom = /(?:sandbox:\/|\/api\/(?:generation|uploads|attachments)\/|!\[[^\]]*\]\(|\[(?:download|open (?:file|image))[^\]]*\]\(|\[(?:image|docx|pdf|file)[ _:-](?:generated|generating|ready)|\bhere(?:['’]s| is) (?:your|the) (?:fixed |corrected |new |updated |edited )*(?:image|photo|picture|logo|file|document)\b)/i;

export function requiresActionEvidence(request) {
  return actionRequest.test(request);
}

const readClaim = /\b(?:i|we)(?:['’]ve| have)? (?:just )?(?:checked|searched|read|opened|accessed|retrieved|fetched) (?:your |the )?(inbox|gmail|outlook|drive|calendar|emails?|slack|github|notion|youtube|dropbox|onedrive|jira|linear|trello|asana)\b/gi;

function unsupportedRead(text, services) {
  for (const [, target] of text.matchAll(readClaim)) {
    const name = target.toLowerCase();
    const matches = /^(?:emails?|inbox)$/.test(name) ? /gmail|outlook/i :
      name === "drive" ? /^(?:google )?drive$/i : new RegExp("\\b"+name+"\\b","i");
    if (![...services].some(service => matches.test(service))) return true;
  }
  return false;
}

export function unsupportedAction(text, request, verifiedReads = []) {
  const plain = String(text).replace(/[*_`]/g,"").trim();
  return unsupportedRead(plain, verifiedReads) || assertion.test(plain) || passive.test(plain) || promise.test(plain) ||
    phantom.test(text) || (requiresActionEvidence(request) && completion.test(plain));
}

// Stop incremental disclosure when a possible receipt begins, including a
// split link or first-person promise. The checked final answer replaces it.
export function holdActionText(text) {
  return phantom.test(text) || /\b(?:I(?! could not| cannot| can’t| can\x27t)|we|done|fixed|completed|sent|saved|delivered|image|photo|file|document|email|message|build|project|uploaded|let me)\b|\[|sandbox:|\/api\//i.test(text);
}
