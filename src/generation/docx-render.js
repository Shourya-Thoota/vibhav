import {
  AlignmentType, BorderStyle, Document, Footer, Header, ImageRun, LevelFormat, Packer, PageNumber, Paragraph, ShadingType, Table, TableCell,
  TableRow, TextRun, WidthType,
} from "docx";
import { omittedFigureNote, planFigures } from "./document-figures.js";

/* ==========================================================================
   Word documents that look made, not dumped.

   A document plan is a title and sections whose bodies are plain text:
   paragraphs on their own lines, hyphen bullets, numbered lines, and the
   occasional short "Label:" line. This turns that into a styled .docx:
   - one style sheet: Georgia headings over Calibri 11 pt body at 1.15
     spacing, in a print-safe navy with one teal rule under the title;
   - real Word bullet and numbered lists (numbering restarts per list);
   - short lines ending in a colon become subheadings, and a leading
     "Answer:" style label is set in bold;
   - headings are kept with the text after them, so none strands at the
     foot of a page;
   - the title and date open page one; later pages carry the title in a
     quiet running header, and every page is numbered "Page X of Y";
   - figures are the real image files, embedded at the column width with
     alt text and a "Figure N." caption; tables are native Word tables;
   - an exam or worksheet opens with a name line, questions that need a
     written answer get ruled answer lines, and a section can start a new
     page (the answer key); a report or guide gets a cover and contents.
   The user's document carries no VibhavGPT branding on the page.
   ========================================================================== */

const FONT_BODY = "Calibri";
const FONT_HEAD = "Georgia";
const INK = "1F2A37";
const NAVY = "0C1A2E";
const HEADING = "12355B";
const MUTED = "5B6B7D";
const RULE = "0C6A7D";

// Half-points for sizes, twentieths of a point for spacing (Word's units).
const pt = (value) => value * 2;
const twip = (value) => value * 20;

const BULLET = /^\s*(?:[-*•–]\s+)(.+)$/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.+)$/;
const SUBHEADING = /^[^\s].{1,78}:$/;
const LABEL = /^([A-Z][A-Za-z0-9 ()'/&-]{1,28}):\s+(\S.*)$/;

// **bold** survives from some sources (a reply converted to a file); render
// it as bold rather than printing the asterisks.
function runs(text, base = {}) {
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((part) => (part.startsWith("**") && part.endsWith("**")
    ? new TextRun({ ...base, text: part.slice(2, -2), bold: true })
    : new TextRun({ ...base, text: part.replace(/\*\*/g, "") })));
}

function bodyParagraph(line, keepNext = false) {
  const label = line.match(LABEL);
  if (label) return new Paragraph({ keepNext, keepLines: keepNext, children: [new TextRun({ text: `${label[1]}: `, bold: true, color: NAVY }), ...runs(label[2])] });
  return new Paragraph({ keepNext, keepLines: keepNext, children: runs(line) });
}

// One section body to Word paragraphs. Lists are grouped so each new list
// restarts its numbering; a numbered list that does not start at 1 keeps
// the author's own numbers as text, so "3." never turns back into "1.".
const OPTION = /^\s*(?:[A-Ha-h][.)]|\([A-Ha-h]\))\s+/;

function answerLines(count = 3) {
  return Array.from({ length: count }, (_, index) => new Paragraph({
    spacing: { before: twip(8), after: index === count - 1 ? twip(10) : 0 },
    keepNext: index < count - 1,
    border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "94A3AF", space: 1 }, between: { style: BorderStyle.SINGLE, size: 4, color: "94A3AF", space: 1 } },
    children: [],
  }));
}

// A question block is a numbered line and the lines under it, up to the next numbered line. With answerSpace, a block that offers no
// lettered or bulleted options (a written-answer question) is followed by ruled lines to write on.
function questionBlocks(lines) {
  const blocks = [];
  let current = null;
  for (const line of lines) {
    if (NUMBERED.test(line)) { current = { lines: [line] }; blocks.push(current); continue; }
    if (current) current.lines.push(line);
    else blocks.push({ lines: [line], loose: true });
  }
  return blocks;
}

// One section body to Word paragraphs. Lists are grouped so each new list
// restarts its numbering; a numbered list that does not start at 1 keeps
// the author's own numbers as text, so "3." never turns back into "1.".
export function bodyToParagraphs(body, counter, { answerSpace = false } = {}) {
  const allLines = String(body).replace(/\r/g, "").split("\n");
  if (answerSpace || allLines.some(line => OPTION.test(line))) {
    const out = [];
    for (const block of questionBlocks(allLines)) {
      out.push(...linesToParagraphs(block.lines, counter, block));
      const choices = block.lines.slice(1).some((line) => OPTION.test(line) || BULLET.test(line));
      if (answerSpace && !block.loose && !choices) out.push(...answerLines());
    }
    return out;
  }
  return linesToParagraphs(allLines, counter);
}

function linesToParagraphs(lines, counter, block = null) {
  const out = [];
  let list = block?.list ?? null;
  const endList = () => { list = null; };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trimEnd();
    if (!line.trim()) { endList(); continue; }
    const bullet = line.match(BULLET);
    const numbered = !bullet && line.match(NUMBERED);
    if (bullet) {
      if (list?.kind !== "bullet") list = { kind: "bullet" };
      const level = /^\s{2,}/.test(line) ? 1 : 0;
      out.push(new Paragraph({ numbering: { reference: "vibhav-bullets", level }, children: runs(bullet[1]) }));
      continue;
    }
    if (numbered) {
      // Questions split into blocks keep their own numbers, so answer lines between them never restart the count.
      if (block) {
        out.push(new Paragraph({ keepNext: true, indent: { left: twip(22), hanging: twip(18) }, children: [new TextRun({ text: `${numbered[1]}.\t`, bold: true, color: HEADING }), ...runs(numbered[2])] }));
        continue;
      }
      if (list?.kind !== "number") list = { kind: "number", literal: numbered[1] !== "1", instance: (counter.lists += 1) };
      out.push(list.literal
        ? new Paragraph({ indent: { left: twip(22), hanging: twip(18) }, children: [new TextRun({ text: `${numbered[1]}.\t` }), ...runs(numbered[2])] })
        : new Paragraph({ numbering: { reference: "vibhav-numbers", level: 0, instance: list.instance }, children: runs(numbered[2]) }));
      continue;
    }
    // A lettered option under a numbered question sits indented under it, and the question list carries on after it.
    if (!block && list?.kind === "number" && OPTION.test(line)) {
      out.push(new Paragraph({ keepLines: true, keepNext: index < lines.findLastIndex(candidate => candidate.trim()), indent: { left: twip(44) }, spacing: { after: twip(2) }, children: runs(line.trim()) }));
      continue;
    }
    endList();
    if (block && OPTION.test(line)) {
      out.push(new Paragraph({ keepLines: true, keepNext: index < lines.findLastIndex(candidate => candidate.trim()), indent: { left: twip(44) }, spacing: { after: twip(2) }, children: runs(line.trim()) }));
      continue;
    }
    const next = lines.slice(index + 1).find((candidate) => candidate.trim());
    if (SUBHEADING.test(line.trim()) && next !== undefined) {
      out.push(new Paragraph({ style: "VibhavSubheading", children: runs(line.trim().replace(/:$/, "")) }));
      continue;
    }
    out.push(bodyParagraph(line.trim()));
  }
  return out;
}

const CONTENT_WIDTH_PX = 624; // 6.5 in at 96 px per inch: US Letter less one-inch margins.

function figureParagraphs(entry, asset, reason, classroom) {
  if (!asset) {
    return [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: twip(6), after: twip(10) }, children: [new TextRun({ text: omittedFigureNote(entry.number, reason), italics: true, color: MUTED, size: pt(9.5) })] })];
  }
  const scale = Math.min(1, CONTENT_WIDTH_PX / asset.width, (classroom && entry.figure.kind !== "diagram" && entry.figure.kind !== "chart" ? 235 : 520) / asset.height);
  const width = Math.round(asset.width * scale);
  const height = Math.round(asset.height * scale);
  const alt = entry.figure.alt || entry.figure.caption || `Figure ${entry.number}`;
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: true,
      spacing: { before: twip(10), after: twip(4) },
      children: [new ImageRun({ type: "png", data: asset.buffer, transformation: { width, height }, altText: { title: `Figure ${entry.number}`, description: alt, name: `figure-${entry.number}` } })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: twip(12) },
      children: [new TextRun({ text: `Figure ${entry.number}.`, bold: true, color: NAVY, size: pt(9.5) }), new TextRun({ text: entry.figure.caption ? ` ${entry.figure.caption}` : "", color: MUTED, size: pt(9.5) })],
    }),
  ];
}

function tableBlock(table) {
  const cell = (value, header) => new TableCell({
    shading: header ? { type: ShadingType.CLEAR, fill: "E8EEF5", color: "auto" } : undefined,
    margins: { top: twip(3), bottom: twip(3), left: twip(5), right: twip(5) },
    children: [new Paragraph({ spacing: { after: 0 }, children: [new TextRun({ text: value, bold: header, color: header ? NAVY : INK, size: pt(10) })] })],
  });
  const out = [];
  if (table.caption) out.push(new Paragraph({ keepNext: true, spacing: { before: twip(8), after: twip(4) }, children: [new TextRun({ text: table.caption, bold: true, color: NAVY, size: pt(10) })] }));
  out.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({ tableHeader: true, children: table.columns.map((value) => cell(value, true)) }),
      ...table.rows.map((row) => new TableRow({ cantSplit: true, children: row.map((value) => cell(value, false)) })),
    ],
  }));
  out.push(new Paragraph({ spacing: { after: twip(8) }, children: [] }));
  return out;
}

export function formatDocumentDate(date = new Date()) {
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date);
}

export async function renderDocx(plan, { date = new Date(), assets = new Map(), omitted = new Map() } = {}) {
  const counter = { lists: 0 };
  const figures = planFigures(plan);
  const classroom = plan.audience === "teacher" || ["worksheet","exam"].includes(plan.kind) || /\banswer key\b/i.test(plan.subtitle || "");
  const cover = !classroom && (plan.kind === "report" || plan.kind === "guide") && plan.sections.length >= 4;
  const children = [];
  if (cover) {
    children.push(
      new Paragraph({ spacing: { before: twip(200) }, children: [] }),
      new Paragraph({ style: "Title", children: [new TextRun(plan.title)] }),
      ...(plan.subtitle ? [new Paragraph({ style: "VibhavSubtitle", children: [new TextRun(plan.subtitle)] })] : []),
      new Paragraph({ style: "VibhavDateline", border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: RULE, space: 10 } }, children: [new TextRun(formatDocumentDate(date))] }),
      new Paragraph({ style: "Heading1", pageBreakBefore: true, children: [new TextRun("Contents")] }),
      ...plan.sections.map((section, index) => new Paragraph({ spacing: { after: twip(4) }, children: [new TextRun({ text: `${index + 1}.  `, color: MUTED }), new TextRun(section.heading)] })),
    );
  } else {
    children.push(new Paragraph({ style: "Title", children: [new TextRun(plan.title)] }));
    if (plan.subtitle) children.push(new Paragraph({ style: "VibhavSubtitle", children: [new TextRun(plan.subtitle)] }));
    if (!classroom) children.push(new Paragraph({
      style: "VibhavDateline",
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: RULE, space: 10 } },
      children: [new TextRun(formatDocumentDate(date))],
    }));
  }
  if (plan.kind === "exam" || plan.kind === "worksheet") {
    children.push(new Paragraph({ spacing: { after: twip(12) }, children: [new TextRun({ text: "Name ______________________________     Date ______________     Score ________", color: INK })] }));
  }
  for (const [sectionIndex, section] of plan.sections.entries()) {
    children.push(new Paragraph({ style: "Heading1", pageBreakBefore: Boolean(section.newPage) || (cover && sectionIndex === 0), children: [new TextRun(section.heading)] }));
    const material = [
      ...(section.table ? tableBlock(section.table) : []),
      ...figures.filter((item) => item.sectionIndex === sectionIndex).flatMap((entry) => figureParagraphs(entry, assets.get(entry.key), omitted.get(entry.key), classroom)),
    ];
    const keepTeacherEntry = plan.audience === "teacher" && section.body.length <= 1500;
    const keepFigureIntro = classroom && !section.table && section.figures?.length &&
      !section.answerSpace && section.body.length <= 300 && !section.body.includes("\n");
    const paragraphs = keepTeacherEntry || keepFigureIntro ? section.body.split("\n").filter(line => line.trim()) : null;
    const text = paragraphs
      ? paragraphs.map((line, index) => bodyParagraph(line, keepFigureIntro || index < paragraphs.length - 1))
      : !section.body ? [] : bodyToParagraphs(section.body, counter, { answerSpace: section.answerSpace === true });
    // Questions come after the table and figures they ask about ("The table shows...", "Using Figure 2..."); elsewhere text leads.
    children.push(...(section.answerSpace === true ? [...material, ...text] : [...text, ...material]));
  }

  const muted = { font: FONT_BODY, size: pt(9), color: MUTED };
  const document = new Document({
    creator: "VibhavOS",
    title: plan.title,
    styles: {
      default: {
        document: {
          run: { font: FONT_BODY, size: pt(11), color: INK },
          paragraph: { spacing: { line: classroom ? 264 : 276, after: twip(classroom ? 5 : 8) } },
        },
        title: {
          run: { font: FONT_HEAD, size: pt(28), color: classroom ? "000000" : NAVY },
          paragraph: { spacing: { before: 0, after: twip(4), line: 240 } },
        },
        heading1: {
          run: { font: FONT_HEAD, size: pt(16), color: classroom ? "000000" : HEADING, bold: false },
          paragraph: { spacing: { before: twip(classroom ? 12 : 20), after: twip(6) }, keepNext: true, keepLines: true },
        },
        listParagraph: { paragraph: { spacing: { after: twip(4) } } },
      },
      paragraphStyles: [
        {
          id: "VibhavDateline",
          name: "Dateline",
          basedOn: "Normal",
          run: { font: FONT_BODY, size: pt(10), color: MUTED },
          paragraph: { spacing: { after: twip(18) } },
        },
        {
          id: "VibhavSubtitle",
          name: "Subtitle",
          basedOn: "Normal",
          run: { font: FONT_HEAD, size: pt(14), color: classroom ? "000000" : MUTED },
          paragraph: { spacing: { after: twip(6) } },
        },
        {
          id: "VibhavSubheading",
          name: "Subheading",
          basedOn: "Normal",
          next: "Normal",
          run: { font: FONT_BODY, size: pt(11.5), color: NAVY, bold: true },
          paragraph: { spacing: { before: twip(10), after: twip(4) }, keepNext: true },
        },
      ],
    },
    numbering: {
      config: [
        {
          reference: "vibhav-bullets",
          levels: [
            { level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: twip(22), hanging: twip(14) } }, run: { color: RULE } } },
            { level: 1, format: LevelFormat.BULLET, text: "–", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: twip(44), hanging: twip(14) } }, run: { color: MUTED } } },
          ],
        },
        {
          reference: "vibhav-numbers",
          levels: [
            { level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: twip(22), hanging: twip(18) } }, run: { color: HEADING } } },
          ],
        },
      ],
    },
    sections: [{
      properties: {
        titlePage: true,
        // US Letter with extra vertical writing room on classroom handouts.
        page: {
          size: { width: twip(612), height: twip(792) },
          margin: { top: twip(classroom ? 54 : 72), right: twip(72), bottom: twip(classroom ? 54 : 72), left: twip(72), header: twip(36), footer: twip(36) },
        },
      },
      headers: {
        first: new Header({ children: [new Paragraph({ children: [] })] }),
        default: new Header({
          children: [new Paragraph({
            alignment: AlignmentType.RIGHT,
            border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "D5DCE5", space: 6 } },
            children: [new TextRun({ ...muted, text: plan.title })],
          })],
        }),
      },
      footers: {
        first: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ ...muted, children: ["Page ", PageNumber.CURRENT, " of ", PageNumber.TOTAL_PAGES] })] })] }),
        default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ ...muted, children: ["Page ", PageNumber.CURRENT, " of ", PageNumber.TOTAL_PAGES] })] })] }),
      },
      children,
    }],
  });
  return Packer.toBuffer(document);
}
