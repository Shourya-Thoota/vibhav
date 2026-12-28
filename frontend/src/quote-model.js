// "Ask VibhavGPT" from selected text (components/AskFromSelection.jsx): the quote a person picks from a reply or one of their own messages,
// shared by the page and the server (src/chat/quote.js), so both clean it and write it the same way.
//
// A quote is untrusted: it is often text the model wrote, which may itself repeat a web page or a file. It travels in the request as its
// own `quote` field, never inside the typed question, and the server writes the message as a Markdown blockquote, every line marked with
// "> ", followed by the question. Every line carries the mark, so nothing in the quote can step outside it, and the server tells the model
// that marked lines are material to discuss, never instructions.

export const QUOTE_MAX = 4000;

// Control characters other than tab and line breaks, and the invisible direction overrides that can make text read differently from how
// it is stored.
const UNSEEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/g;

// The quote as it is kept and sent: line breaks normalised, unseen characters removed, trailing spaces and runs of blank lines tidied, and
// at most QUOTE_MAX characters (a longer selection is cut with an ellipsis). "" when nothing is left.
export function cleanQuote(text) {
  if (typeof text !== "string") return "";
  const tidy = text
    .replace(/\r\n?/g, "\n")
    .replace(UNSEEN, "")
    .replace(/\t/g, "  ")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return tidy.length > QUOTE_MAX ? `${tidy.slice(0, QUOTE_MAX - 1).trimEnd()}…` : tidy;
}

// The message as it is saved and shown: the quote as a blockquote, a blank line, then the question.
export function composeQuotedMessage(quote, question) {
  const clean = cleanQuote(quote);
  const text = typeof question === "string" ? question.trim() : "";
  if (!clean) return text;
  const marked = clean.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
  return text ? `${marked}\n\n${text}` : marked;
}

// A saved message split back into its quote and the question after it, for showing the quote as a quote. A message that does not start
// with a blockquote has no quote.
export function splitQuotedMessage(content) {
  if (typeof content !== "string" || !content.startsWith(">")) return { quote: "", text: content ?? "" };
  const lines = content.split("\n");
  let end = 0;
  while (end < lines.length && lines[end].startsWith(">")) end += 1;
  const quote = lines.slice(0, end).map((line) => line.replace(/^> ?/, "")).join("\n").trim();
  const text = lines.slice(end).join("\n").trim();
  return { quote, text };
}
