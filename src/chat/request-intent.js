// Is a message asking for something, or talking about building it? "Implement document creation in our API so users can create a DOCX",
// "Review this PR: adds createDocx()", or a pasted engineering brief that mentions web search, DOCX files and images is software work
// about those capabilities, not a request to use them. Tools that a message would otherwise trigger by its words (a document, a picture,
// an automatic web search) check this first. Two independent signals are needed, so "Make a PDF report on our API" still makes a file.
const SIGNALS = [
  /\b(?:implement(?:s|ed|ing|ation)?|refactor\w*|debug\w*|regression|codebase|repo(?:sitory)?|stack\s*trace|endpoint|backend|frontend|middleware|schema|migrations?|deploy(?:ment|ed|ing)?|commit(?:s|ted)?|merge|branch|release candidate|feature flag|toggles?)\b/i,
  /\b(?:pull request|code review|unit tests?|integration tests?|end-to-end tests?|e2e|test suite|ci\b|typescript|lint)\b|\bPR\s*#?\d*\b/i,
  /`[^`\n]{2,}`|\b[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*\s*\(\)|\b\w+\(\)|\b[\w./-]+\.(?:js|jsx|ts|tsx|mjs|py|rb|go|css|sql|yml|yaml)\b/,
  /\b(?:my|our|the|this)\s+(?:app|application|api|product|platform|server|service|system|ui|composer|router|pipeline|architecture|website|chatbot|assistant)\b/i,
  // How an assistant decides what to do is itself a software topic (production, 2026-12-15: "My application keeps generating spreadsheets
  // when customers ask about spreadsheet features. How should I redesign the intent detection system...").
  /\b(?:intent\s+(?:detection|classification|classifiers?|routing|router)|classifiers?|tool[- ]calling|function[- ]calling|keyword[- ]based|false\s+positives?|(?:trigger(?:s|ed|ing)?)\s+(?:unnecessarily|incorrectly|wrongly|by\s+mistake)|LLMs?|prompt\s+engineering)\b/i,
  /\b(?:users?\s+(?:can|should|must|will)|the\s+model\s+(?:should|must)|production\s+(?:error|bug|issue|reproduction|displays))\b/i,
  /^\s*(?:P[0-3]\b|bug\b|fix\b|todo\b|acceptance criteria|requirements?:|required (?:behaviou?r|changes))/im,
];

export function discussesSoftware(message) {
  const text = String(message ?? "");
  let hits = 0;
  for (const signal of SIGNALS) if (signal.test(text) && ++hits >= 2) return true;
  return false;
}
