// A counted request for new pictures anywhere in the message, however it is worded: "containing two original generated images",
// "with 3 labelled illustrations", "an illustrated packet". Pictures that already exist (attached, uploaded, existing) are never counted.
const COUNTS = { a: 1, an: 1, one: 1, single: 1, "1": 1, two: 2, "2": 2, three: 3, "3": 3, four: 4, "4": 4, some: 2, several: 2 };
const NEW_PICTURES = /\b(an?|one|single|two|three|four|some|several|[1-4])\s+((?:[\w-]+\s+){0,4}?)(images?|pictures?|illustrations?|photos?|drawings?)\b/gi;
const CREATION = /\b(?:generat\w*|creat\w*|draw\w*|make|made|render\w*|includ\w*|embed\w*|add\w*|contain\w*|featur\w*|with|illustrat\w*)\b/i;
// "... images I uploaded", "... pictures from my last upload", "... images above": pictures that already exist.
const existingAfter = (text, end) => /^\s*(?:(?:that\s+|which\s+)?(?:I|we|you)\s+(?:uploaded|attached|sent|shared|added|gave)|above\b|below\b|attached\b|uploaded\b|(?:from|in)\s+(?:my|our|the)\s+(?:last\s+|previous\s+)?(?:upload|attachment|file|message|folder)s?\b)/i.test(text.slice(end, end + 40));
function counted(text) {
  if (!CREATION.test(text)) return 0;
  for (const match of text.matchAll(NEW_PICTURES)) {
    if (/\b(?:existing|attached|uploaded|above|previous|same|my|your|these|those|of)\b/i.test(match[2])) continue;
    if (/\b(?:existing|attached|uploaded|the|these|those|my|our|your|both)\s*$/i.test(text.slice(Math.max(0, match.index - 20), match.index))) continue;
    if (existingAfter(text, match.index + match[0].length)) continue;
    const count = COUNTS[match[1].toLowerCase()];
    return /s$/i.test(match[3]) ? Math.max(count, 2) : Math.min(count, 1) || 1;
  }
  return /\billustrated\s+(?:[\w-]+\s+){0,3}?(?:packet|worksheet|document|docx|pdf|report|guide|handout|booklet|presentation|slides?|deck)\b/i.test(text) ? 1 : 0;
}

// Only the user's request can require a new image. Never infer consent from a writer or skill.
export function requestedPictures(text) {
  if (/\b(?:without|no)\s+(?:any\s+)?(?:images?|pictures?|illustrations?|photos?)\b|\b(?:do not|don't|never)\s+(?:generate|draw|create|make|add|include)\b[^.!?]{0,40}\b(?:images?|pictures?|illustrations?|photos?)\b/i.test(text)) return 0;
  text = text.replace(/\b(?:keep|reuse|retain|preserve|use)\s+(?:(?:the|all|my|our)\s+)?(?:existing|attached|uploaded)\s+(?:images?|pictures?|illustrations?|photos?|diagrams?)\b/gi, "");
  const match = text.match(/\b(?:generate|draw|create|render|make|include|embed|add)\s+(?:(?:me|some|new|an?|two|2|three|3|four|4)\s+)?(?:(?!(?:about|on|of|from|using|explaining|describing|for)\b)[\w-]+\s+){0,4}?(images?|pictures?|illustrations?|photos?)\b/i);
  if (!match) {
    const withImages = text.match(/\b(?:document|docx|pdf|slides?|presentation)\s+with\s+(?:an? |new |generated )?(images?|pictures?|illustrations?)\b/i);
    return withImages ? (/s$/i.test(withImages[1]) ? 2 : 1) : counted(text);
  }
  if (/\b(?:existing|attached|uploaded|already)\b/i.test(match[0]) || existingAfter(text, match.index + match[0].length)) return 0;
  if (/\b(?:the|these|those|my|our|your|both)\s+(?:[\w-]+\s+){0,2}$/i.test(match[0].slice(0, -match[1].length))) return 0;
  if (/\b(?:document|report|pdf|docx|slides?)\b/i.test(match[0]) && !/\bwith\b/i.test(match[0])) return 0;
  if (/\b(?:one|1|single)\b/i.test(match[0])) return 1;
  if (/\b(?:three|3)\b/i.test(match[0])) return 3;
  if (/\b(?:four|4)\b/i.test(match[0])) return 4;
  return /s$/i.test(match[1]) ? 2 : 1;
}

const SLIDE_WORDS = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
const SLIDES = new RegExp(String.raw`\b(\d{1,2}|${SLIDE_WORDS.join("|")})(\s*-\s*|\s+)slides?\b`, "gi");
// Not a length for the whole deck: an estimate or a limit ("about 5 slides"), a range ("5-7 slides"), or some slides of one ("add two slides").
const NOT_A_LENGTH = /(?:\b(?:about|around|approximately|roughly|some|least|most|than|to|or|over|under|maximum|minimum|max|min|add|adding|insert|remove|delete|first|last|next|another|other|extra|additional|the|these|those|my|our|your|slides?|every|per)\s+(?:of\s+)?|[-–~]\s*)$/i;
const COVER_APART = /^[^.!?]{0,40}?\b(?:plus|and|not\s+(?:counting|including)|excluding|besides)\s+(?:an?\s+|the\s+|one\s+)?(?:separate\s+)?(?:title|cover)\b/i;

// "A deck with two slides on causes" is about part of a deck; "create two slides on causes" and "exactly two slides on causes" are not.
const PART_AFTER = /^\s+(?:on|about|for|of|covering|explaining|showing|that|which|with|where)\b/i;
const WHOLE_BEFORE = /\b(?:exactly|create|make|generate|build|prepare|produce|design|write|give\s+me|need|want|in)(?:\s+(?:me|us))?(?:\s+exactly)?\s*$/i;

// The exact number of slides a request gives for its whole deck, counting the cover; null when it gives none, or it is not clear which.
export function requestedSlides(text) {
  text = String(text ?? "");
  const named = new Set(); // "a five-slide deck"
  const plain = new Set(); // "a deck with five slides"
  for (const match of text.matchAll(SLIDES)) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (NOT_A_LENGTH.test(before) || /^\s+(?:or\s+(?:so|more|less|fewer)|max(?:imum)?|min(?:imum)?|at\s+most|per|each)\b/i.test(after)) continue;
    const word = match[1].toLowerCase();
    const count = (Number(word) || SLIDE_WORDS.indexOf(word) + 1) + (COVER_APART.test(after) ? 1 : 0);
    if (match[2].includes("-") || /^\s+(?:[\w-]+\s+){0,2}?(?:deck|presentation|powerpoint|pptx|slideshow)\b/i.test(after) && !/s$/i.test(match[0])) named.add(count);
    else if (!PART_AFTER.test(after) || WHOLE_BEFORE.test(before)) plain.add(count);
  }
  const counts = named.size ? named : plain;
  const [count] = counts;
  // A plan holds at most 24 sections, so a longer deck cannot be promised to the slide.
  return counts.size === 1 && count >= 2 && count <= 25 ? count : null;
}

export function biologyCluster(text) {
  return /\bbio(?:logy|logical)?\b/i.test(text) && /\bcluster(?:[- ]style)?\s+(?:problems|questions)\b/i.test(text);
}

// A topic-free worksheet has a complete shared stimulus even if the writer would omit figures.
export function defaultCluster(text) {
  return biologyCluster(text) && requestedPictures(text) === 2 &&
    !text.toLowerCase().replace(/\b(?:please|generate|make|create|bio|biology|images|pictures|illustrations|and|add|put|embed|them|in|into|a|an|document|docx|pdf|with|cluster|style|questions|problems|two|2)\b/g,"").replace(/[\s,.-]/g,"");
}

export function leafCluster() {
  return { title: "Biology | Water loss in leaves", kind: "exam", sections: [
    { heading: "A changing environment", body: "Students compared two groups of the same plant species under equal light and temperature. They sealed the soil to prevent evaporation. Over one hour, plants in dry air lost an average of 6 g of water. Plants in humid air lost 2 g. Use these simulated observations and both figures to answer the questions.",
      figures: [
        { kind: "illustration", caption: "Leaf structure", prompt: "Biology textbook cross-section diagram of a leaf showing internal air spaces and a pore in the lower epidermis. Clear magnified cutaway, no lettering." },
        { kind: "illustration", caption: "A stoma at higher magnification", prompt: "Top view botanical diagram of two curved guard cells surrounding an open stomatal pore among leaf epidermal cells, no lettering." }
      ] },
    { heading: "Use the evidence", answerSpace: true, body: "1. Trace the path of water vapor from the air spaces in Figure 1 through the structure in Figure 2.\n2. How many times as much water did the dry-air group lose? Show your calculation.\n3. Explain the difference using the humidity gradient.\n4. Predict how narrowing the pore in Figure 2 would change water loss in dry air. Explain your reasoning." }
  ] };
}

export function illustrationPolicy({ modelKey, privateHistory, contextEnabled, providerOpen, allowance }) {
  if (modelKey === "vesper" || privateHistory || !contextEnabled || !providerOpen)
    return { illustrations: false, reason: "images-off" };
  if (!allowance) return { illustrations: false, reason: "usage" };
  return allowance.authorized ? { illustrations: true, remaining: allowance.remaining } : { illustrations: false, reason: "allowance" };
}
