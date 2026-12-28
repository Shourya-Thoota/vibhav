// A reviewed document plan, and the figures made for it, to a file in the requested format.
//
// Every format keeps its own native structure: Word paragraphs, lists and tables (docx-render.js); PowerPoint slides with editable text,
// native tables and pictures; PDF pages with real text, embedded image files, running headers, page numbers, bookmarks and, for a report
// or guide, a contents page; HTML with <figure> and <table> and no script. The text formats (Markdown, text, CSV, JSON) carry the words and
// tables; they cannot hold images, so no figures are made for them (document-figures.js IMAGE_FORMATS).
//
// `assets` maps a figure key from planFigures ("fig-1") to { buffer, mimeType, width, height }. A figure without an asset is left out of
// the file; the pipeline (document-pipeline.js) decides whether that is acceptable and says so in the reply.
import JSZip from "jszip";
import pptxgen from "pptxgenjs";
import PDFDocument from "pdfkit";
import { renderDocx, formatDocumentDate } from "./docx-render.js";
import { FONT_FILES, omittedFigureNote, planFigures } from "./document-figures.js";
import { validateDocumentPlan } from "./document-plan.js";

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function escapeCsv(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

const markdownCell = (value) => String(value).replace(/\|/g, "\\|").replace(/\n/g, " ");

// Each section's figures in order: those with an asset, and those left out (with the note that takes their place).
function figuresBySection(plan, assets, omitted = new Map()) {
  const map = new Map();
  for (const entry of planFigures(plan)) {
    const asset = assets.get(entry.key);
    const note = asset ? null : omittedFigureNote(entry.number, omitted.get(entry.key));
    if (!map.has(entry.sectionIndex)) map.set(entry.sectionIndex, []);
    map.get(entry.sectionIndex).push({ ...entry, asset, note });
  }
  return map;
}

const tableText = (table) => [table.caption, table.columns.join(" | "), ...table.rows.map((row) => row.join(" | "))].filter(Boolean).join("\n");

// ---- PDF -------------------------------------------------------------------------------------------------------------------------------

const PAGE = { width: 612, height: 792, margin: 72 };
const CONTENT_WIDTH = PAGE.width - PAGE.margin * 2;
const COLORS = { ink: "#1f2a37", navy: "#0c1a2e", heading: "#12355b", muted: "#5b6b7d", rule: "#0c6a7d", line: "#b8c2ce", fill: "#e8eef5" };
const BULLET = /^\s*(?:[-*•–]\s+)(.+)$/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.+)$/;
const OPTION = /^\s*(?:[A-Ha-h][.)]|\([A-Ha-h]\))\s+/;
const SUBHEADING = /^[^\s].{1,78}:$/;

function pdfBody(pdf, body, { answerSpace = false } = {}) {
  const lines = String(body).replace(/\r/g, "").split("\n");
  const ensure = (height) => { if (pdf.y + height > PAGE.height - PAGE.margin) pdf.addPage(); };
  let blockHasOptions = false;
  let inQuestion = false;
  const closeQuestion = () => {
    if (answerSpace && inQuestion && !blockHasOptions) {
      ensure(66);
      for (let index = 0; index < 3; index += 1) {
        pdf.y += 20;
        pdf.moveTo(PAGE.margin + 18, pdf.y).lineTo(PAGE.margin + CONTENT_WIDTH, pdf.y).lineWidth(0.6).strokeColor(COLORS.line).stroke();
      }
      pdf.y += 10;
    }
    inQuestion = false;
    blockHasOptions = false;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const line = raw.trim();
    if (!line) { pdf.y += 5; continue; }
    const numbered = line.match(NUMBERED);
    if (numbered) closeQuestion();
    pdf.x = PAGE.margin;
    const bullet = line.match(BULLET);
    if (bullet) {
      if (inQuestion) blockHasOptions = true;
      ensure(16);
      const indent = /^\s{2,}/.test(raw) ? 30 : 14;
      pdf.font("body").fontSize(11).fillColor(COLORS.rule).text("•", PAGE.margin + indent - 10, pdf.y, { continued: false, lineBreak: false });
      pdf.moveUp().font("body").fillColor(COLORS.ink).text(bullet[1].replace(/\*\*/g, ""), PAGE.margin + indent + 4, pdf.y, { width: CONTENT_WIDTH - indent - 4, lineGap: 3 });
      continue;
    }
    if (numbered) {
      inQuestion = true;
      ensure(18);
      pdf.font("bold").fontSize(11).fillColor(COLORS.heading).text(`${numbered[1]}.`, PAGE.margin, pdf.y, { width: 20, lineBreak: false });
      pdf.moveUp().font("body").fillColor(COLORS.ink).text(numbered[2].replace(/\*\*/g, ""), PAGE.margin + 22, pdf.y, { width: CONTENT_WIDTH - 22, lineGap: 3 });
      continue;
    }
    if (inQuestion && OPTION.test(line)) {
      blockHasOptions = true;
      ensure(16);
      pdf.font("body").fontSize(10.5).fillColor(COLORS.ink).text(line, PAGE.margin + 40, pdf.y, { width: CONTENT_WIDTH - 40, lineGap: 2 });
      continue;
    }
    const next = lines.slice(index + 1).find((candidate) => candidate.trim());
    if (SUBHEADING.test(line) && next !== undefined) {
      ensure(40);
      pdf.y += 4;
      pdf.font("bold").fontSize(11.5).fillColor(COLORS.navy).text(line.replace(/:$/, ""), PAGE.margin, pdf.y, { width: CONTENT_WIDTH });
      pdf.y += 2;
      continue;
    }
    ensure(16);
    pdf.font("body").fontSize(11).fillColor(COLORS.ink).text(line.replace(/\*\*/g, ""), PAGE.margin, pdf.y, { width: CONTENT_WIDTH, lineGap: 3, paragraphGap: 4 });
  }
  closeQuestion();
}

function pdfTable(pdf, table) {
  const columns = table.columns.length;
  const width = CONTENT_WIDTH / columns;
  const pad = 5;
  const rowHeight = (cells, font) => Math.max(...cells.map((cell) => pdf.font(font).fontSize(9.5).heightOfString(cell, { width: width - pad * 2 }))) + pad * 2;
  const drawRow = (cells, header) => {
    const height = rowHeight(cells, header ? "bold" : "body");
    if (pdf.y + height > PAGE.height - PAGE.margin) { pdf.addPage(); if (!header) drawRow(table.columns, true); }
    const top = pdf.y;
    if (header) pdf.rect(PAGE.margin, top, CONTENT_WIDTH, height).fill(COLORS.fill);
    cells.forEach((cell, index) => {
      pdf.font(header ? "bold" : "body").fontSize(9.5).fillColor(header ? COLORS.navy : COLORS.ink).text(cell, PAGE.margin + index * width + pad, top + pad, { width: width - pad * 2 });
    });
    pdf.moveTo(PAGE.margin, top + height).lineTo(PAGE.margin + CONTENT_WIDTH, top + height).lineWidth(0.5).strokeColor(COLORS.line).stroke();
    pdf.y = top + height;
  };
  pdf.y += 6;
  // A table that fits on one page is never split: it starts the next page instead (with its caption).
  const captionHeight = table.caption ? pdf.font("bold").fontSize(10).heightOfString(table.caption, { width: CONTENT_WIDTH }) + 3 : 0;
  const total = captionHeight + rowHeight(table.columns, "bold") + table.rows.reduce((sum, row) => sum + rowHeight(row, "body"), 0);
  if (total <= PAGE.height - PAGE.margin * 2 && pdf.y + total > PAGE.height - PAGE.margin) pdf.addPage();
  if (table.caption) {
    if (pdf.y + 60 > PAGE.height - PAGE.margin) pdf.addPage();
    pdf.font("bold").fontSize(10).fillColor(COLORS.navy).text(table.caption, PAGE.margin, pdf.y, { width: CONTENT_WIDTH });
    pdf.y += 3;
  }
  drawRow(table.columns, true);
  for (const row of table.rows) drawRow(row, false);
  pdf.y += 10;
  pdf.x = PAGE.margin;
}

function pdfFigure(pdf, entry) {
  const { asset } = entry;
  if (!asset) {
    if (pdf.y + 30 > PAGE.height - PAGE.margin) pdf.addPage();
    pdf.y += 6;
    pdf.font("body").fontSize(9.5).fillColor(COLORS.muted).text(entry.note, PAGE.margin, pdf.y, { width: CONTENT_WIDTH, align: "center" });
    pdf.y += 8;
    pdf.x = PAGE.margin;
    return;
  }
  const caption = `Figure ${entry.number}.${entry.figure.caption ? ` ${entry.figure.caption}` : ""}`;
  const captionHeight = pdf.font("body").fontSize(9.5).heightOfString(caption, { width: CONTENT_WIDTH });
  const fit = (maxHeight) => Math.min(CONTENT_WIDTH / asset.width, maxHeight / asset.height);
  const full = fit(360);
  // Space left on this page: a figure that still shows at two-thirds of its size or more is set there, smaller, rather than leaving the
  // rest of the page empty; otherwise it starts the next page at full size.
  const room = PAGE.height - PAGE.margin - pdf.y - captionHeight - 24;
  let scale = full;
  if (asset.height * full > room) {
    const shrunk = fit(room);
    if (room > 0 && shrunk >= full * 0.65) scale = shrunk;
    else pdf.addPage();
  }
  const width = asset.width * scale;
  const height = asset.height * scale;
  pdf.y += 8;
  const top = pdf.y;
  pdf.image(asset.buffer, PAGE.margin + (CONTENT_WIDTH - width) / 2, top, { width, height });
  pdf.y = top + height + 6;
  pdf.font("body").fontSize(9.5).fillColor(COLORS.muted).text(caption, PAGE.margin, pdf.y, { width: CONTENT_WIDTH, align: "center" });
  pdf.y += 10;
  pdf.x = PAGE.margin;
}

// One pass over the plan. `contents` is the page each section starts on, from an earlier pass, for the contents page; the pass returns
// the pages it found, so a second pass can print them (the contents page is always exactly one page, so the numbers do not move).
async function pdfPass(plan, assets, { date, contents = null, omitted }) {
  const chunks = [];
  const pdf = new PDFDocument({
    size: "LETTER",
    margin: PAGE.margin,
    bufferPages: true,
    autoFirstPage: true,
    lang: "en-US",
    displayTitle: true,
    info: { Title: plan.title, Creator: "VibhavOS", ...(plan.subtitle ? { Subject: plan.subtitle } : {}) },
  });
  pdf.registerFont("body", FONT_FILES.regular);
  pdf.registerFont("bold", FONT_FILES.bold);
  pdf.on("data", (chunk) => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => { pdf.on("end", resolve); pdf.on("error", reject); });
  const figures = figuresBySection(plan, assets, omitted);
  const cover = (plan.kind === "report" || plan.kind === "guide") && plan.sections.length >= 4;
  const sectionPages = [];
  if (cover) {
    pdf.y = 250;
    pdf.font("bold").fontSize(30).fillColor(COLORS.navy).text(plan.title, PAGE.margin, pdf.y, { width: CONTENT_WIDTH });
    if (plan.subtitle) pdf.moveDown(0.4).font("body").fontSize(15).fillColor(COLORS.muted).text(plan.subtitle, { width: CONTENT_WIDTH });
    pdf.moveDown(0.8);
    pdf.moveTo(PAGE.margin, pdf.y).lineTo(PAGE.margin + 140, pdf.y).lineWidth(2).strokeColor(COLORS.rule).stroke();
    pdf.moveDown(0.8).font("body").fontSize(11).fillColor(COLORS.muted).text(formatDocumentDate(date), PAGE.margin, pdf.y);
    pdf.addPage();
    pdf.font("bold").fontSize(18).fillColor(COLORS.heading).text("Contents", PAGE.margin, PAGE.margin);
    pdf.moveDown(0.8);
    for (const [index, section] of plan.sections.entries()) {
      const y = pdf.y;
      pdf.font("body").fontSize(11).fillColor(COLORS.ink).text(`${index + 1}.  ${section.heading}`, PAGE.margin, y, { width: CONTENT_WIDTH - 50 });
      const next = pdf.y;
      pdf.font("body").fontSize(11).fillColor(COLORS.muted).text(contents ? String(contents[index]) : "", PAGE.margin + CONTENT_WIDTH - 40, y, { width: 40, align: "right" });
      pdf.y = next + 4;
    }
  } else {
    pdf.font("bold").fontSize(24).fillColor(COLORS.navy).text(plan.title, PAGE.margin, PAGE.margin, { width: CONTENT_WIDTH });
    if (plan.subtitle) pdf.moveDown(0.2).font("body").fontSize(13).fillColor(COLORS.muted).text(plan.subtitle, { width: CONTENT_WIDTH });
    pdf.moveDown(0.3).font("body").fontSize(10).fillColor(COLORS.muted).text(formatDocumentDate(date), { width: CONTENT_WIDTH });
    pdf.moveDown(0.5);
    pdf.moveTo(PAGE.margin, pdf.y).lineTo(PAGE.margin + CONTENT_WIDTH, pdf.y).lineWidth(1.5).strokeColor(COLORS.rule).stroke();
    pdf.moveDown(0.8);
  }
  if (plan.kind === "exam" || plan.kind === "worksheet") {
    pdf.font("body").fontSize(11).fillColor(COLORS.ink).text("Name ______________________________     Date ______________     Score ________", PAGE.margin, pdf.y, { width: CONTENT_WIDTH });
    pdf.moveDown(1);
  }
  for (const [index, section] of plan.sections.entries()) {
    if (section.newPage || (cover && index === 0)) pdf.addPage();
    else if (pdf.y + 80 > PAGE.height - PAGE.margin) pdf.addPage();
    else pdf.y += 8;
    sectionPages.push(pdf.bufferedPageRange().start + pdf.bufferedPageRange().count);
    pdf.outline.addItem(section.heading);
    pdf.font("bold").fontSize(16).fillColor(COLORS.heading).text(section.heading, PAGE.margin, pdf.y, { width: CONTENT_WIDTH });
    pdf.y += 6;
    const material = () => {
      if (section.table) pdfTable(pdf, section.table);
      for (const entry of figures.get(index) ?? []) pdfFigure(pdf, entry);
    };
    // Questions come after the table and figures they ask about; elsewhere the text leads.
    if (section.answerSpace === true) material();
    if (section.body) pdfBody(pdf, section.body, { answerSpace: section.answerSpace === true });
    if (section.answerSpace !== true) material();
  }
  // Running header (from page 2) and "Page X of Y" footer, written once the page count is known.
  const range = pdf.bufferedPageRange();
  for (let page = range.start; page < range.start + range.count; page += 1) {
    pdf.switchToPage(page);
    const bottom = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    if (page > range.start) {
      pdf.font("body").fontSize(8.5).fillColor(COLORS.muted).text(plan.title, PAGE.margin, 40, { width: CONTENT_WIDTH, align: "right", lineBreak: false, height: 12, ellipsis: true });
      pdf.moveTo(PAGE.margin, 54).lineTo(PAGE.margin + CONTENT_WIDTH, 54).lineWidth(0.4).strokeColor("#d5dce5").stroke();
    }
    pdf.font("body").fontSize(8.5).fillColor(COLORS.muted).text(`Page ${page + 1} of ${range.count}`, PAGE.margin, PAGE.height - 44, { width: CONTENT_WIDTH, align: "center", lineBreak: false });
    pdf.page.margins.bottom = bottom;
  }
  pdf.end();
  await finished;
  return { buffer: Buffer.concat(chunks), sectionPages, cover };
}

async function renderPdf(plan, assets, date, omitted) {
  const first = await pdfPass(plan, assets, { date, omitted });
  if (!first.cover) return first.buffer;
  return (await pdfPass(plan, assets, { date, contents: first.sectionPages, omitted })).buffer;
}

// ---- PowerPoint ------------------------------------------------------------------------------------------------------------------------

// pptxgenjs 4.0.1 lists one slide master per slide in [Content_Types].xml but writes only the one every layout uses, so the list names
// files that do not exist. An entry goes only when its file is absent: no part and no relationship is touched.
async function withoutMissingParts(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const types = await zip.file("[Content_Types].xml").async("string");
  zip.file("[Content_Types].xml", types.replace(/<Override PartName="\/([^"]+)"[^>]*\/>/g, (entry, part) => (zip.file(part) ? entry : "")));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

async function renderPptx(plan, assets, omitted) {
  const deck = new pptxgen();
  deck.layout = "LAYOUT_WIDE";
  deck.author = "VibhavOS";
  deck.title = plan.title;
  deck.subject = plan.subtitle || plan.title;
  const all = figuresBySection(plan, assets, omitted);
  const figures = new Map([...all].map(([index, list]) => [index, list.filter((entry) => entry.asset)]));
  const titleSlide = deck.addSlide();
  titleSlide.background = { color: "0C1A2E" };
  titleSlide.addText(plan.title, { x: 0.8, y: 2.3, w: 11.7, h: 1.2, fontSize: 36, bold: true, color: "FFFFFF", fontFace: "Georgia" });
  if (plan.subtitle) titleSlide.addText(plan.subtitle, { x: 0.8, y: 3.5, w: 11.7, h: 0.7, fontSize: 18, color: "C9D6E5" });
  titleSlide.addShape("rect", { x: 0.8, y: 4.4, w: 1.6, h: 0.06, fill: { color: "0C6A7D" }, line: { color: "0C6A7D" } });
  if (plan.notes) titleSlide.addNotes(plan.notes);
  // Every slide after the title carries PowerPoint's own slide-number field, so the numbers are right however slides are added.
  const slideNumber = { x: 12.2, y: 7.0, w: 0.6, h: 0.3, fontSize: 10, color: "5B6B7D", align: "right" };
  const figureSlides = (section, entries) => {
    for (const entry of entries) {
      const figureSlide = deck.addSlide();
      figureSlide.slideNumber = slideNumber;
      figureSlide.addText(section.heading, { x: 0.6, y: 0.3, w: 12.1, h: 0.5, fontSize: 16, color: "5B6B7D" });
      const scale = Math.min(12.1 / entry.asset.width, 5.4 / entry.asset.height);
      const height = entry.asset.height * scale;
      figureSlide.addImage({ data: `${entry.asset.mimeType};base64,${entry.asset.buffer.toString("base64")}`, x: 0.6 + (12.1 - entry.asset.width * scale) / 2, y: 0.95, w: entry.asset.width * scale, h: height, altText: entry.figure.alt || entry.figure.caption || `Figure ${entry.number}` });
      figureSlide.addText(`Figure ${entry.number}.${entry.figure.caption ? ` ${entry.figure.caption}` : ""}`, { x: 0.6, y: 0.95 + height + 0.1, w: 12.1, h: 0.45, fontSize: 12, color: "5B6B7D", align: "center", fit: "shrink" });
    }
  };
  for (const [index, section] of plan.sections.entries()) {
    const sectionFigures = figures.get(index) ?? [];
    const questions = section.answerSpace === true;
    const side = sectionFigures.length === 1 && !section.table;
    // Questions follow the figures they ask about.
    if (questions && !side) figureSlides(section, sectionFigures);
    const slide = deck.addSlide();
    slide.slideNumber = slideNumber;
    // A section with one figure puts it beside the text; with a table the table takes the slide below the heading.
    slide.addText(section.heading, { x: 0.6, y: 0.4, w: 12.1, h: 0.7, fontSize: 26, bold: true, color: "12355B", fontFace: "Georgia" });
    slide.addShape("rect", { x: 0.6, y: 1.12, w: 1.1, h: 0.05, fill: { color: "0C6A7D" }, line: { color: "0C6A7D" } });
    if (section.table) {
      if (section.body) slide.addText(section.body, { x: 0.6, y: 1.35, w: 12.1, h: 1.4, fontSize: 15, color: "1F2937", valign: "top", fit: "shrink" });
      if (section.table.caption) slide.addText(section.table.caption, { x: 0.6, y: 2.8, w: 12.1, h: 0.4, fontSize: 13, bold: true, color: "12355B" });
      const rows = [section.table.columns.map((text) => ({ text, options: { bold: true, fill: { color: "E8EEF5" }, color: "0C1A2E" } })), ...section.table.rows.map((row) => row.map((text) => ({ text })))];
      slide.addTable(rows, { x: 0.6, y: section.table.caption ? 3.25 : 2.85, w: 12.1, fontSize: 12, color: "1F2937", border: { type: "solid", color: "B8C2CE", pt: 0.75 }, autoPage: true, autoPageRepeatHeader: true });
    } else if (section.body) {
      slide.addText(section.body, { x: 0.6, y: 1.35, w: side ? 6.4 : 12.1, h: 5.6, fontSize: 17, color: "1F2937", valign: "top", margin: 0.06, fit: "shrink", breakLine: false });
    }
    if (side) {
      const [entry] = sectionFigures;
      const scale = Math.min(5.5 / entry.asset.width, 4.6 / entry.asset.height);
      slide.addImage({ data: `${entry.asset.mimeType};base64,${entry.asset.buffer.toString("base64")}`, x: 7.3 + (5.5 - entry.asset.width * scale) / 2, y: 1.45, w: entry.asset.width * scale, h: entry.asset.height * scale, altText: entry.figure.alt || entry.figure.caption || `Figure ${entry.number}` });
      slide.addText(`Figure ${entry.number}.${entry.figure.caption ? ` ${entry.figure.caption}` : ""}`, { x: 7.3, y: 1.45 + entry.asset.height * scale + 0.12, w: 5.5, h: 0.6, fontSize: 11, color: "5B6B7D", align: "center", valign: "top", fit: "shrink" });
    }
    const notes = (all.get(index) ?? []).filter((entry) => !entry.asset).map((entry) => entry.note);
    if (notes.length) slide.addText(notes.join(" "), { x: 0.6, y: 6.75, w: 11.4, h: 0.4, fontSize: 10, italic: true, color: "5B6B7D", fit: "shrink" });
    // The presenter's notes go in PowerPoint's own notes pane for this slide, editable there and never shown on the slide.
    if (section.notes) slide.addNotes(section.notes);
    // Several figures: each gets a slide of its own after the section (before it for questions), so none is shrunk to a thumbnail.
    if (!questions && !side) figureSlides(section, sectionFigures);
  }
  return withoutMissingParts(await deck.write({ outputType: "nodebuffer" }));
}

// ---- HTML ------------------------------------------------------------------------------------------------------------------------------

function renderHtml(plan, assets, omitted) {
  const figures = figuresBySection(plan, assets, omitted);
  const sections = plan.sections.map((section, index) => {
    const paragraphs = !section.body ? "" : section.body.split(/\n{2,}/).map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`).join("\n");
    const table = section.table
      ? `<table>${section.table.caption ? `<caption>${escapeHtml(section.table.caption)}</caption>` : ""}<thead><tr>${section.table.columns.map((cell) => `<th scope="col">${escapeHtml(cell)}</th>`).join("")}</tr></thead><tbody>${section.table.rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
      : "";
    const pictures = (figures.get(index) ?? []).map((entry) => !entry.asset ? `<p class="figure-note">${escapeHtml(entry.note)}</p>` : `<figure><img src="data:${entry.asset.mimeType};base64,${entry.asset.buffer.toString("base64")}" width="${entry.asset.width}" height="${entry.asset.height}" alt="${escapeHtml(entry.figure.alt || entry.figure.caption || `Figure ${entry.number}`)}"><figcaption><strong>Figure ${entry.number}.</strong> ${escapeHtml(entry.figure.caption)}</figcaption></figure>`).join("\n");
    return `<section${section.newPage ? ' class="new-page"' : ""}>\n<h2>${escapeHtml(section.heading)}</h2>\n${paragraphs}\n${table}\n${pictures}\n</section>`;
  }).join("\n");
  const style = "body{font:16px/1.6 Georgia,serif;color:#1f2a37;max-width:46rem;margin:3rem auto;padding:0 1.25rem}h1,h2{color:#12355b;line-height:1.25}h1{font-size:2rem;margin-bottom:.25rem}.subtitle{color:#5b6b7d;font-size:1.15rem;margin-top:0}figure{margin:1.5rem 0;text-align:center}img{max-width:100%;height:auto}figcaption,.figure-note{color:#5b6b7d;font-size:.9rem}.figure-note{text-align:center;font-style:italic}table{border-collapse:collapse;width:100%;margin:1rem 0;font-size:.95rem}caption{font-weight:bold;text-align:left;margin-bottom:.4rem}th,td{border:1px solid #b8c2ce;padding:.4rem .6rem;text-align:left;vertical-align:top}th{background:#e8eef5}@media print{.new-page{break-before:page}}";
  return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(plan.title)}</title><style>${style}</style></head>\n<body>\n<main>\n<h1>${escapeHtml(plan.title)}</h1>\n${plan.subtitle ? `<p class="subtitle">${escapeHtml(plan.subtitle)}</p>\n` : ""}${sections}\n</main>\n</body>\n</html>\n`;
}

// ---- entry point -----------------------------------------------------------------------------------------------------------------------

export async function renderDocument({ format, plan, assets = new Map(), omitted = new Map(), date = new Date() }) {
  const normalized = validateDocumentPlan(plan);
  const withTable = (section) => (section.table ? `${section.body}\n\n${tableText(section.table)}` : section.body);
  const plainText = `${normalized.title}\n\n${normalized.sections.map((section) => `${section.heading}\n\n${withTable(section)}`).join("\n\n")}\n`;
  if (format === "md") {
    const table = (t) => `${t.caption ? `**${t.caption}**\n\n` : ""}| ${t.columns.map(markdownCell).join(" | ")} |\n| ${t.columns.map(() => "---").join(" | ")} |\n${t.rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`).join("\n")}`;
    const markdown = `# ${normalized.title}\n\n${normalized.subtitle ? `${normalized.subtitle}\n\n` : ""}${normalized.sections.map((section) => `## ${section.heading}\n\n${section.body}${section.table ? `\n\n${table(section.table)}` : ""}`).join("\n\n")}\n`;
    return { buffer: Buffer.from(markdown, "utf8"), extension: ".md", mimeType: "text/markdown" };
  }
  if (format === "txt") return { buffer: Buffer.from(plainText, "utf8"), extension: ".txt", mimeType: "text/plain" };
  if (format === "json") {
    const out = { title: normalized.title, ...(normalized.subtitle ? { subtitle: normalized.subtitle } : {}), sections: normalized.sections.map(({ heading, body, table }) => ({ heading, body, ...(table ? { table } : {}) })) };
    return { buffer: Buffer.from(`${JSON.stringify(out, null, 2)}\n`, "utf8"), extension: ".json", mimeType: "application/json" };
  }
  if (format === "csv") {
    // A document with exactly one table is that table as a spreadsheet; otherwise one row per section, as before.
    const tables = normalized.sections.filter((section) => section.table);
    const rows = tables.length === 1
      ? [tables[0].table.columns, ...tables[0].table.rows].map((row) => row.map(escapeCsv).join(","))
      : ["section,content", ...normalized.sections.map((section) => `${escapeCsv(section.heading)},${escapeCsv(withTable(section))}`)];
    return { buffer: Buffer.from(`${rows.join("\r\n")}\r\n`, "utf8"), extension: ".csv", mimeType: "text/csv" };
  }
  if (format === "html") return { buffer: Buffer.from(renderHtml(normalized, assets, omitted), "utf8"), extension: ".html", mimeType: "text/html" };
  if (format === "docx") {
    return { buffer: await renderDocx(normalized, { assets, omitted, date }), extension: ".docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  }
  if (format === "pptx") {
    return { buffer: await renderPptx(normalized, assets, omitted), extension: ".pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
  }
  if (format === "pdf") return { buffer: await renderPdf(normalized, assets, date, omitted), extension: ".pdf", mimeType: "application/pdf" };
  throw Object.assign(new Error("Choose a supported document type."), { status: 400 });
}
