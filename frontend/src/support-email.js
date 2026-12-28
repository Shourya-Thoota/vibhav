// The support address, and the one way it is shown on the site: always as a mailto: link (2026-11-26).
//
// Policy and help text is written as plain sentences ("email VibhavGPT Support"), and the same sentences are the assistant's product
// facts (product-knowledge.js), so the data stays plain text. Where a sentence is shown on a page, these helpers turn the address in it into
// a link: emailParts for React (components/EmailText.jsx) and linkEmailsHtml for the HTML the build writes (scripts/public-html.js).

export const SUPPORT_EMAIL = "support@vibhavgpt.com";
export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}`;
export const SUPPORT_LABEL = "VibhavOS Support";

const ADDRESS = /support@vibhavgpt\.com|VibhavOS Support/g;

/** The text split around each support address: [{ text }, { email }, { text }, …]. Empty text pieces are left out. */
export function emailParts(text) {
  const value = String(text ?? "");
  const parts = [];
  let last = 0;
  for (const match of value.matchAll(ADDRESS)) {
    if (match.index > last) parts.push({ text: value.slice(last, match.index) });
    parts.push({ email: SUPPORT_EMAIL });
    last = match.index + match[0].length;
  }
  if (last < value.length) parts.push({ text: value.slice(last) });
  return parts;
}

/** HTML that is already escaped, with each support address made a mailto: link. */
export function linkEmailsHtml(escapedHtml) {
  return String(escapedHtml ?? "").replace(ADDRESS, `<a href="${SUPPORT_MAILTO}">${SUPPORT_LABEL}</a>`);
}
