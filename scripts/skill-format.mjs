// Observable requirements of the science-explainer acceptance case. Never infer
// success from classifier output or from the presence of a skill in a prompt.
export function checkScienceReply(text) {
  const lines = String(text ?? "").trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const closing = lines.at(-1) === "Stay curious.";
  if (closing) lines.pop();
  const labels = ["short answer", "how it works", "an everyday example", "check yourself"];
  const headings = [];
  for (const [index, line] of lines.entries()) {
    const label = line.replace(/^#{1,6}\s+/, "").replace(/\*\*|__/g, "").replace(/:$/, "").toLowerCase();
    if (labels.includes(label) || /^#{1,6}\s/.test(line)) headings.push({ index, label });
  }
  const sections = headings.length === 4 && headings[0].index === 0 && headings.every(({ index, label }, i) =>
    label === labels[i] && (headings[i + 1]?.index ?? lines.length) > index + 1);
  const quiz = lines.slice((headings.find(h => h.label === "check yourself")?.index ?? lines.length) + 1);
  const options = quiz.slice(-4).map(line => line.replace(/^[-*]\s+/, "").replace(/\*\*|__/g, "").trim());
  const choices = new Set();
  const stem = quiz.slice(0, -4).join(" ");
  const quizText = quiz.join(" ").replace(/\*\*|__/g, "");
  const question = options.length === 4 && /^[^?]+\?$/.test(stem)
    && !/\b(?:answer|correct (?:choice|option))\s*(?:is|:)\s*(?:option\s+)?[A-D]\b|\b[A-D]\s+is\s+correct\b|[✅✔✓]/i.test(quizText)
    && !/[\[(]\s*(?:correct|right|answer|correct answer)\s*[\])]/i.test(quizText)
    && options.every((line, i) => {
      const match = line.match(/^([A-D])[).:]\s+([^?]+)$/);
      if (match?.[1] !== "ABCD"[i]) return false;
      const choice = match[2].trim().normalize("NFKC").replace(/\s+/g, " ").replace(/[.!]+$/, "").trim().toLowerCase();
      if (!choice || choices.has(choice)) return false;
      choices.add(choice);
      return true;
    });
  return { sections, question, closing };
}
