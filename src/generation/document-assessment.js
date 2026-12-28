// The writer proposes data. The server assembles separate student and teacher
// views and computes supported arithmetic before either view reaches a renderer.
const KEY_REQUEST = /\b(?:answer\s+key|teacher\s+(?:key|copy)|marking\s+guide)\b/i;
const SEPARATE = /\b(?:student[- ]only|without (?:an? |the )?answer key|keep (?:the )?(?:answer )?key separate|(?:separate|omit|exclude) (?:the )?(?:answers|answer key))\b/i;
const ASSESSMENT = /\b(?:worksheets?|review (?:packets?|clusters?|docx)|(?:practice|review|cluster(?:[- ]style)?) (?:questions|problems)|quizzes|quiz|exams?|assessments?)\b/i;
const REVISION = /\b(?:revis(?:e|ed|ion)|edit|update|modify|correct|fix|change|remove|replace|add|shorten|expand|make)\b/i;
const LOCAL_CHANGE = /\bquestion\s+(\d{1,2})\b/gi;
const ANSWER_LEAK = /(?:^|\n)\s*(?:[>*#_\s]*)(?:teacher\s+)?(?:answer\s+key\b|answers\b\s*:|solutions?\s*:|correct\s+answers?\b|answer\s*:|scoring\s+rubric\b)|\b(?:correct (?:answer|option) is|answer key below)\b/im;

export function documentIntent(request, prior, sourceContext = "") {
  const text = String(request ?? "");
  const student = SEPARATE.test(text);
  const keyFirst = /\b(?:create|write|generate|make|prepare|produce|provide|export|need) (?:me )?(?:(?:a|an|the|separate|teacher) ){0,4}(?:answer key|teacher key|teacher copy|marking guide)\b/i.test(text);
  const teacher = keyFirst || (!student && KEY_REQUEST.test(text) && /^\s*(?:please\s+)?(?:the\s+)?(?:answer key|teacher key|teacher copy|marking guide)\b/i.test(text));
  const revision = !teacher && !!prior && REVISION.test(text) &&
    /\b(?:previous|existing|same|that|this|it|revise|revised|revision|question\s+\d|update|edit|remove|replace)\b/i.test(text);
  const targets = [...new Set([...text.matchAll(LOCAL_CHANGE)].map(match => Number(match[1])))];
  return {
    audience: teacher ? "teacher" : student || (revision && prior?.questions) || (sourceContext.trim() && ASSESSMENT.test(text)) ? "student" : null,
    revision,
    target: revision && targets.length === 1 && !/\b(?:all|other) questions\b/i.test(text) ? targets[0] : null,
    removeFigures: /\b(?:remove|omit|delete|drop|replace)\b[^.!?\n]{0,45}\b(?:images?|pictures?|figures?|illustrations?|diagrams?)\b|\b(?:without|no)\s+(?:any\s+)?(?:images?|pictures?|figures?|illustrations?|diagrams?)\b/i.test(text),
  };
}

// The writer sometimes adds an answer key, or "Answer:" lines, to the student copy. The key is written separately from the same questions,
// so those are taken out of the student copy instead of failing the whole document. Anything that still discloses a solution afterwards
// (an inline "the correct answer is", a revealing caption) fails the checks below as before.
const ANSWER_SECTION = /^\s*(?:[>*#_\s]*)(?:teacher(?:'s)?\s+)?(?:answer\s+key|answers?|solutions?|worked\s+solutions?|mark(?:ing)?\s+(?:scheme|guide)|scoring\s+rubric|correct\s+answers?)\b/i;
const ANSWER_LINE = /^\s*(?:[>*#_\s-]*)(?:teacher\s+)?(?:answer\s+key\b|answers?\s*:|solutions?\s*:|correct\s+answers?\s*:|scoring\s+rubric\b)/i;
// A section this empties is dropped. One that arrived with no text is kept for the empty-section check (document-plan.js) to judge.
const blank = section => typeof section?.body !== "string" || !section.body.trim();
export function withoutAnswers(sections) {
  return (Array.isArray(sections) ? sections : [])
    .filter(section => !ANSWER_SECTION.test(String(section?.heading ?? "")))
    .map(section => !blank(section)
      ? { ...section, body: section.body.split("\n").filter(line => !ANSWER_LINE.test(line)).join("\n").trim(), stripped: true }
      : section)
    .filter(section => section && (!section.stripped || section.body || section.table || section.figures?.length))
    .map(({ stripped: _stripped, ...section }) => section);
}

// A heading that only announces the questions ("Multiple-Choice Questions") with nothing of its own under it. The questions come from the
// questions array and are placed in the Questions section, so the bare heading is folded into that section instead of being shown empty.
const QUESTION_HEADING = /\b(?:questions?|multiple[- ]choice|short[- ]answers?|written responses?)\b/i;
const announcesQuestions = section => blank(section) && !section?.table && !section?.figures?.length && QUESTION_HEADING.test(String(section?.heading ?? ""));

const invalid = message => Object.assign(new Error(message + " No document was delivered."), { status: 422, code: "document-draft-invalid" });
const flat = value => String(value ?? "").trim().replace(/\s+/gu, " ");
const safeText = (value, length) => typeof value === "string" && flat(value).length <= length ? flat(value) : "";
const numbers = text => [...String(text).matchAll(/[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g)].map(match => Number(match[0].replace(/[−,]/g, ch => ch === "−" ? "-" : "")));
const letters = "ABCDEF";

function checkedQuestions(entries, evidence) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 24) throw invalid("The student draft did not supply structured questions.");
  const values = new Set(numbers(evidence));
  return entries.map(entry => {
    const prompt = safeText(entry?.prompt, 900);
    const options = entry?.options == null ? [] : Array.isArray(entry.options) ? entry.options.map(option => safeText(option, 250)) : null;
    if (!prompt || !options || (options.length && (options.length < 2 || options.length > 6 || options.some(option => !option)
      || new Set(options.map(option => option.toLowerCase())).size !== options.length))
      || !Number.isInteger(entry.points) || entry.points < 1 || entry.points > 20
      || ANSWER_LEAK.test(prompt) || options.some(option => ANSWER_LEAK.test(option))) {
      throw invalid("A student question was malformed or disclosed a solution.");
    }
    if (evidence && numbers(prompt.replace(/\b(?:figure|table|chart|diagram)\s+\d+\b/gi, "")).some(value => !values.has(value))) throw invalid("A question introduced a number absent from the supplied sources or instructions.");
    // Deliberately drop every other field, including the correct choice, scoring notes and solutions.
    return { prompt, options, points: entry.points };
  });
}

const arithmetic = Object.freeze({
  difference: { arity: 2, apply: ([a, b]) => a - b, show: ([a, b]) => `${a} − ${b}` },
  sum: { arity: 2, apply: ([a, b]) => a + b, show: ([a, b]) => `${a} + ${b}` },
  product: { arity: 2, apply: ([a, b]) => a * b, show: ([a, b]) => `${a} × ${b}` },
  ratio: { arity: 2, apply: ([a, b]) => a / b, show: ([a, b]) => `${a} ÷ ${b}` },
  percentage: { arity: 2, apply: ([a, b]) => a / b * 100, show: ([a, b]) => `${a} ÷ ${b} × 100` },
  percent_change: { arity: 2, apply: ([a, b]) => (b - a) / a * 100, show: ([a, b]) => `(${b} − ${a}) ÷ ${a} × 100` },
  scaled_difference: { arity: 4, apply: ([a, b, c, d]) => (a - b) * c / d, show: ([a, b, c, d]) => `(${a} − ${b}) × ${c} ÷ ${d}` },
});

export function assessmentEvidenceLines(source) {
  return String(source).split(/\r?\n/).map(flat).filter(Boolean);
}

function teacherSections(answers, questions, source) {
  if (!Array.isArray(answers) || answers.length !== questions.length) throw invalid("The key does not match the delivered questions.");
  const corpus = flat(source);
  const sourceLines = assessmentEvidenceLines(source);
  const sections = questions.map((question, index) => {
    const answer = answers[index];
    if (!answer || answer.question !== index + 1) throw invalid("The key does not match the delivered questions.");
    const citations = answer.evidence;
    if (!Array.isArray(citations) || !citations.length || citations.length > 6) throw invalid("The key returned malformed source citations.");
    const excerpts = [...new Set(citations.flatMap(citation => {
      if (Number.isInteger(citation) && citation > 0) {
        const excerpt = sourceLines[citation - 1];
        if (excerpt && excerpt.length <= 2400) {
          // An indexed table row also carries its column headings and units.
          let header = citation - 1;
          if (excerpt.includes("|")) {
            const columns = excerpt.split("|").length;
            const sameTable = line => line && line.split("|").length === columns;
            while (header > 0 && sameTable(sourceLines[header - 1])) header -= 1;
            // A compact table gives the grader complete context for deciding
            // what the measurements cannot establish, including omitted conditions.
            if (answer.insufficient === true) {
              let end = citation;
              while (sameTable(sourceLines[end]) && end - header < 8) end += 1;
              const table = sourceLines.slice(header, end);
              if (!sameTable(sourceLines[end]) && table.length <= 8 && table.every(line => line.length <= 600)) return table;
            }
          }
          return header < citation - 1 ? [sourceLines[header], excerpt] : [excerpt];
        }
      } else {
        const excerpt = safeText(citation, 600);
        if (excerpt.length >= 12 && corpus.includes(excerpt)) return [excerpt];
      }
      throw invalid("The key cited evidence absent from the supplied curriculum.");
    }))];
    const lines = [question.prompt];
    if (question.options.length) {
      const correct = answer.choice;
      if (!Number.isInteger(correct) || !question.options[correct] || !excerpts.length) throw invalid("The key could not substantiate a multiple-choice answer.");
      lines.push(`Correct answer: ${letters[correct]}. ${question.options[correct]}`);
    }
    const inputs = new Set(numbers(excerpts.join(" ") + " " + question.prompt));
    const calculations = answer.calculations ?? [];
    if (!Array.isArray(calculations) || calculations.length > 4) throw invalid("The key returned malformed calculations.");
    for (const calculation of calculations) {
      const rule = Object.hasOwn(arithmetic, calculation?.operation) && arithmetic[calculation.operation];
      const values = calculation?.values;
      if (!rule || !Array.isArray(values) || values.length !== rule.arity || values.some(value => !Number.isFinite(value) || !inputs.has(value))) {
        throw invalid("The key used an unverified calculation or operand.");
      }
      const result = rule.apply(values);
      if (!Number.isFinite(result) || Math.abs(result) > 1e15) throw invalid("The key returned an invalid calculation.");
      const rounded = Number(result.toPrecision(8));
      inputs.add(rounded);
      const percent = ["percentage", "percent_change"].includes(calculation.operation);
      lines.push(`Calculation: ${rule.show(values)} = ${rounded}${percent ? "%" : ""}`);
    }
    for (const excerpt of excerpts) lines.push(`Source evidence: “${excerpt}”`);
    if (answer.insufficient === true) lines.push("The supplied material does not establish the remaining answer. Do not require a value or explanation beyond this evidence.");
    if (!question.options.length) lines.push(`Award up to ${question.points} points for a response supported by the evidence${calculations.length ? " and correct working" : ""}.`);
    return { heading: `Question ${index + 1} (${question.points} ${question.points === 1 ? "point" : "points"})`, body: lines.join("\n") };
  });
  return sections;
}

// Older writers sometimes put question blocks in sections. Promote only
// explicit, consecutive numbered questions with bounded choices. Never pass
// the source blocks through to the student document as free-form text.
function splitLegacyQuestions(sections) {
  const stimulus = [];
  const questions = [];
  for (const section of sections) {
    if (!/\b(?:questions?|multiple choice|written responses?)\b/i.test(section?.heading ?? "")) {
      stimulus.push(section);
      continue;
    }
    const current = [];
    for (const line of String(section.body ?? "").split("\n")) {
      const text = line.trim();
      if (!text) continue;
      const question = text.match(/^(\d{1,2})[.)]\s*(?:\((\d{1,2})\s+points?\)\s*)?(.+?)(?:\s*\((\d{1,2})\s+points?\))?$/i);
      if (question) {
        current.push({ number: Number(question[1]), prompt: question[3], points: Number(question[2] || question[4]) || null, options: [] });
        continue;
      }
      const option = text.match(/^([A-F])[.)]\s+(.+)$/i);
      const item = current.at(-1);
      if (option && item && option[1].toUpperCase() === letters[item.options.length]) item.options.push(option[2]);
      else if (item) throw invalid("A question block contained text outside its prompt and options.");
      else if (!/^(?:choose|circle|answer|show|use|write|each)\b/i.test(text) || ANSWER_LEAK.test(text)) {
        throw invalid("A question block contained unverified introductory text.");
      }
    }
    if (!current.length) throw invalid("The student draft did not supply usable questions.");
    questions.push(...current);
  }
  if (questions.some((item, index) => item.number !== index + 1)) throw invalid("The student draft used inconsistent question numbers.");
  return { stimulus, questions: questions.map(({ number, points, ...item }) => ({ ...item, points: points ?? (item.options.length ? 1 : 2) })) };
}

export function projectAssessment(raw, { source = "", request = "", prior = null, intent }) {
  if (intent.audience === "teacher" && prior?.questions?.length) {
    if (!source.trim()) throw invalid("The original curriculum is missing, so the key could not be verified.");
    return { title: `Teacher answer key — ${prior.title}`.slice(0, 200), audience: "teacher",
      sections: teacherSections(raw.answers, prior.questions, source) };
  }
  if (intent.audience !== "student") return raw;
  const draft = Array.isArray(raw.sections) ? raw.sections : [];
  const prepared = Array.isArray(raw.questions) ? { questions: raw.questions, stimulus: draft } : splitLegacyQuestions(draft);
  const questions = checkedQuestions(prepared.questions, source.trim() ? source + "\n" + request + "\n" + (prior?.questions ?? []).map(item => item.prompt).join("\n") : "");
  const stimulus = withoutAnswers(prepared.stimulus).filter(section => !announcesQuestions(section));
  if (stimulus.some(section => ANSWER_LEAK.test([section?.heading, section?.body].join("\n")))) {
    throw Object.assign(invalid("The student draft included answers that were meant to be separate."), { rejectionCode: "answer-leak" });
  }
  const targeted = prior?.questions && intent.target;
  let selected = questions;
  if (targeted) {
    if (intent.target > prior.questions.length || questions.length !== prior.questions.length) throw invalid("The revision changed the question list unexpectedly.");
    selected = prior.questions.map((question, index) => index === intent.target - 1 ? { ...question, prompt: questions[index].prompt } : question);
  }
  const sourceSections = (targeted ? prior.sections.filter(section => !section.questionSection) : stimulus)
    .filter(section => !/^questions?$/i.test(flat(section?.heading)) || section?.table || section?.figures?.length);
  const studentContent = JSON.stringify(sourceSections, (name, value) => /^(answer|answers|solutions?|correctChoice|rubric)$/i.test(name) ? undefined : value);
  const cleanSections = JSON.parse(studentContent);
  // Nothing is left: either all of it was answers, or the draft had only bare headings.
  if (!sourceSections.length && prepared.stimulus.every(blank)) throw Object.assign(invalid("The student draft was missing its reading or source material."), { rejectionCode: "missing-content" });
  if (!sourceSections.length || ANSWER_LEAK.test([raw.title, raw.subtitle].join("\n")) || cleanSections.some(section => section &&
    ANSWER_LEAK.test([section.heading, section.body, section.table?.caption, ...(section.table?.columns ?? []), ...(section.table?.rows ?? []).flat(), ...(section.figures ?? []).flatMap(figure => [figure.caption, figure.alt, ...(figure.diagram?.nodes ?? [])])].join("\n")))) {
    throw Object.assign(invalid("The student draft included answers that were meant to be separate."), { rejectionCode: "answer-leak" });
  }
  if (source.trim()) {
    const values = new Set(numbers(source + "\n" + request));
    for (const section of cleanSections) {
      const cells = section?.table?.rows?.flat() ?? [];
      const chartValues = (section?.figures ?? []).flatMap(figure => (figure?.chart?.series ?? []).flatMap(series => series.values ?? []));
      if ([...numbers(cells.join(" ")), ...chartValues.map(Number)].some(value => !values.has(value))) {
        throw invalid("A table or chart introduced a value absent from the supplied sources.");
      }
    }
  }
  const body = selected.map((question, index) => [
    `${index + 1}. (${question.points} ${question.points === 1 ? "point" : "points"}) ${question.prompt}`,
    ...question.options.map((option, position) => `${letters[position]}. ${option}`),
  ].join("\n")).join("\n\n");
  return { title: targeted ? prior.title : raw.title, subtitle: targeted ? prior.subtitle : raw.subtitle, kind: "worksheet", audience: "student",
    questions: selected, sections: [...cleanSections, { heading: "Questions", body, answerSpace: true, questionSection: true }] };
}

export function hasStudentAnswerLeak(plan) {
  return ANSWER_LEAK.test(plan.sections.map(section => [section.heading, section.body].join("\n")).join("\n"));
}
