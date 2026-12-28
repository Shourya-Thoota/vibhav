// What the image model may see of a conversation (2026-11-29). An image asked for in Chat or Study can carry context from the conversation
// (image-handoff.js); before any of it reaches the prompt rewriter or the image model, personal data and secrets are taken out: email
// addresses, phone numbers, card and account numbers, government id patterns, IP addresses, and anything shaped like a key or token.
// They are removed, not replaced with a placeholder, because an image model can paint a placeholder as text.

const PATTERNS = [
  // Email addresses.
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  // Keys and tokens: well-known prefixes, bearer tokens, JWTs, and long runs of hex or base64.
  /\b(?:sk|pk|rk|ck)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|github_pat|glpat|xox[abprs]|AKIA|ASIA|AIza|ya29)[A-Za-z0-9._-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[a-z]{2,8}_(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{6,}\b/g,
  /\b[A-Fa-f0-9]{32,}\b/g,
  /\b[A-Za-z0-9+/]{40,}={0,2}/g,
  // IBAN-shaped account numbers.
  /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g,
  // Card numbers: 13 to 19 digits, optionally grouped by spaces or dashes.
  /\b\d(?:[ -]?\d){12,18}\b/g,
  // US social security numbers.
  /\b\d{3}-\d{2}-\d{4}\b/g,
  // Phone numbers: an optional +country code, then at least seven digits in groups.
  /(?:\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/g,
  // IPv4 addresses.
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
];

const MARK = "\u0000";

/**
 * The text with personal data and secrets removed. Only the places something was removed are tidied (the gap closed, a stray bracket
 * dropped); text with nothing to remove comes back exactly as it was, so list separators and spacing are never changed.
 */
export function redactForImagePrompt(text) {
  const original = String(text ?? "");
  let out = original.replace(new RegExp(MARK, "g"), "");
  for (const pattern of PATTERNS) out = out.replace(pattern, MARK);
  if (!out.includes(MARK)) return original;
  return out
    // A run of removals and the spaces around it close to one space, or to the punctuation that followed it.
    .replace(new RegExp(`[ \\t]*${MARK}(?:[ \\t]*${MARK})*[ \\t]*([,.;:!?])?`, "g"), (_gap, punctuation) => punctuation ?? " ")
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
}
