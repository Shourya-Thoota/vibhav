// Checks a card's or question's quotation against the files of the conversation it came from (roadmap 26: "source-grounded cards"). Only
// the exact words count, apart from spacing, case, and the marks a PDF or word processor changes by itself (curly quotes, dashes, a word
// broken over two lines). It says where words were found or that they were not; it never says a card is right.
const plain = (value) => String(value ?? "").normalize("NFKC")
  .replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"')
  .replace(/(\p{L})[­‐-]\s*\n\s*(\p{L})/gu, "$1$2").replace(/­/g, "").replace(/[‐-―−]/g, "-")
  .replace(/\s+/g, " ").trim().toLowerCase();

// Shorter than this could be found almost anywhere by chance, so finding it would show nothing.
export const MIN_QUOTE = 12;

/** For each { quote }: { status: "found", file } | "missing" | "short" (too few words to check) | "none" (no files with text to check). */
export function checkSources(sources, files) {
  const texts = files.map((file) => ({ name: file.displayName ?? file.originalName, text: plain(file.extractedText) }));
  return sources.map(({ quote }) => {
    const words = plain(quote).replace(/^["'\s]+|["'\s.]+$/g, "");
    if (!texts.length) return { status: "none" };
    if (words.length < MIN_QUOTE) return { status: "short" };
    const found = texts.find(({ text }) => text.includes(words));
    return found ? { status: "found", file: found.name } : { status: "missing" };
  });
}
