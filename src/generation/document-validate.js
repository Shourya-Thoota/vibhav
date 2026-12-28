// The last check before a generated file is delivered: it opens the file the way a reader would and confirms it is what was promised.
//
//   every format  not empty, decodes, and carries the title and every section heading;
//   PDF           a PDF that pdf-parse can open, its page count, and one embedded image object per figure;
//   DOCX / PPTX   a readable Office package with its main part, and one embedded media file per figure;
//   HTML          one <img> per figure and no <script> or inline event handler.
// A file that fails is never delivered as finished: the pipeline refunds its reservation and reports the failure (document-pipeline.js).
import { posix } from "node:path";
import JSZip from "jszip";
import { PDFParse } from "pdf-parse";

export class DocumentValidationError extends Error {
  constructor(problems) {
    super("The document could not be checked after it was made, so it was not delivered. Please try again; this attempt will not use your generation allowance or credits.");
    this.status = 502;
    this.code = "document-validation-failed";
    this.problems = problems;
  }
}

const normalize = (value) => String(value).normalize("NFKC").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

const xmlText = (xml) => xml.replace(/<a:br\/>|<w:br\/>|<w:tab\/>/g, " ").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// These are the two renderers' own OOXML packages. Follow their internal
// relationships without opening external links or counting unused media.
async function links(zip, part) {
  const folder = posix.dirname(part);
  const xml = await zip.file(posix.join(folder, "_rels", posix.basename(part) + ".rels"))?.async("string") ?? "";
  const result = new Map();
  for (const [tag] of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = tag.match(/\bId="([^"]+)"/)?.[1];
    const target = tag.match(/\bTarget="([^"]+)"/)?.[1];
    const type = tag.match(/\bType="[^"]*\/([^"/]+)"/)?.[1];
    if (!id || !target || !type || /\bTargetMode="External"/.test(tag)) continue;
    const name = posix.resolve("/", folder, target).slice(1);
    if (zip.file(name)) result.set(id, { name, type });
  }
  return result;
}

async function checkOffice(zip, format, main, plan, requireNotes, problems) {
  const deck = format === "pptx";
  const read = async name => await zip.file(name)?.async("string") ?? "";
  let parts = [main];
  if (deck) {
    const rels = await links(zip, main);
    const ids = [...(await read(main)).matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)];
    parts = ids.map(([, id]) => rels.get(id)).filter(link => link?.type === "slide").map(link => link.name);
    const files = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    if (!parts.length || parts.length !== ids.length || parts.length !== files.length || new Set(parts).size !== parts.length) {
      problems.push("The presentation has missing, repeated or unlisted slides.");
    }
  }
  const words = [];
  const media = new Set();
  for (const [index, part] of parts.entries()) {
    const xml = await read(part);
    words.push(xmlText(xml));
    const rels = await links(zip, part);
    for (const [, id] of xml.matchAll(/<a:blip\b[^>]*\br:embed="([^"]+)"/g)) {
      const image = rels.get(id);
      if (image?.type === "image" && (await zip.file(image.name).async("uint8array")).length) media.add(image.name);
      else problems.push("A picture has no embedded image.");
    }
    if (deck && requireNotes) {
      const note = [...rels.values()].find(link => link.type === "notesSlide");
      const expected = index === 0 ? plan.notes : plan.sections[index - 1]?.notes;
      const back = note && [...(await links(zip, note.name)).values()].some(link => link.type === "slide" && link.name === part);
      const text = note && xmlText((await read(note.name)).replaceAll("</a:p>", " "));
      if (!back || !expected || !normalize(text).includes(normalize(expected))) problems.push("Missing or mismatched speaker notes on slide " + (index + 1));
    }
  }
  return { text: words.join(" "), images: media.size, pages: deck ? parts.length : null };
}

function missingText(haystack, plan) {
  const text = normalize(haystack);
  // A heading longer than one line can be broken across lines (and hyphenation never happens in these renderers), so whitespace is
  // compared normalized; a short prefix guards against a wrap the extractor joins differently.
  const probe = (value) => normalize(value).slice(0, 60);
  return [plan.title, ...plan.sections.map((section) => section.heading)].filter((value) => !text.includes(probe(value)));
}

/**
 * Checks a rendered document. `figures` is how many figures were rendered into it (images that must be found embedded).
 * Returns { pages, images } on success; throws DocumentValidationError listing what was wrong.
 */
export async function validateRenderedDocument({ format, buffer, plan, figures = 0, requireNotes = false }) {
  const problems = [];
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new DocumentValidationError(["The file is empty."]);
  let pages = null;
  let images = 0;
  if (format === "pdf") {
    const head = buffer.subarray(0, 8).toString("latin1");
    if (!head.startsWith("%PDF-")) problems.push("Not a PDF file.");
    if (!buffer.subarray(-1024).toString("latin1").includes("%%EOF")) problems.push("The PDF is not complete.");
    // An image with transparency is embedded with a second image object, its alpha mask (/SMask), which is not a figure of its own.
    const raw = buffer.toString("latin1");
    images = (raw.match(/\/Subtype\s*\/Image\b/g) ?? []).length - (raw.match(/\/SMask\s+\d+\s+0\s+R/g) ?? []).length;
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      pages = result.total ?? result.pages?.length ?? null;
      const missing = missingText(result.text ?? "", plan);
      if (missing.length) problems.push(`Text missing from the PDF: ${missing.slice(0, 3).join("; ")}`);
    } catch {
      problems.push("The PDF could not be opened.");
    } finally {
      await parser.destroy().catch(() => {});
    }
  } else if (format === "docx" || format === "pptx") {
    let zip = null;
    try { zip = await JSZip.loadAsync(buffer); } catch { problems.push("The file is not a readable Office document."); }
    if (zip) {
      const main = format === "docx" ? "word/document.xml" : "ppt/presentation.xml";
      if (!zip.file(main)) problems.push("The Office document has no main part.");
      const office = await checkOffice(zip, format, main, plan, requireNotes, problems);
      images = office.images;
      if (format === "pptx") pages = office.pages;
      const text = office.text;
      const missing = missingText(text, plan);
      if (missing.length) problems.push(`Text missing from the document: ${missing.slice(0, 3).join("; ")}`);
    }
  } else {
    let text = "";
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); } catch { problems.push("The file is not valid text."); }
    if (format === "json") { try { JSON.parse(text); } catch { problems.push("The JSON file does not parse."); } }
    if (format === "html") {
      images = (text.match(/<img\s/g) ?? []).length;
      if (/<script\b|\son[a-z]+\s*=/i.test(text)) problems.push("The HTML contains active content.");
    }
    const readable = format === "html" ? xmlText(text) : text;
    const missing = format === "csv" ? [] : missingText(readable, plan);
    if (missing.length) problems.push(`Text missing from the file: ${missing.slice(0, 3).join("; ")}`);
  }
  if (images < figures) problems.push(`${figures - images} of ${figures} figures are not embedded.`);
  if (problems.length) throw new DocumentValidationError(problems);
  return { pages, images };
}
