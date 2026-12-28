// Marks a typed answer against the expected one and any other accepted wording. Pure, shared by quizzes in replies and the Study library.
//
// It only ever says "exact": the same words, apart from capitals, spacing, punctuation, accents typed as separate marks, a leading
// article, and how a number is written (1,000 = 1000, 0.50 = .5). Anything else is "close" (a letter or two off, or the answer with
// something around it) or "different", and then the learner decides: they are shown both and can count it as right themselves. A wrong
// mark they cannot correct would be worse than asking.
const spaced = (value) => String(value ?? "").normalize("NFC").replace(/[‘’′]/g, "'").replace(/[‐-―−]/g, "-");
// Compare decimal digits directly. Number() rounds long answers and can
// collapse two different values to the same floating-point number.
const quantity = /^([+-]?)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:\s*([%\p{L}°µ]+))?$/u;
function normalizeQuantity(match) {
  const [, sign, digits, unit] = match;
  const [integer, fraction = ""] = digits.replaceAll(",", "").split(".");
  const whole = integer.replace(/^0+/, "") || "0";
  const decimal = fraction.replace(/0+$/, "");
  const negative = sign === "-" && (whole !== "0" || decimal);
  return (negative ? "-" : "") + whole + (decimal ? "." + decimal : "") + (unit ?? "");
}

export function normalizeAnswer(value) {
  const text = spaced(value).replace(/\s+/g, " ").trim();
  // Preserve case in quantities because mW and MW are different units.
  const number = text.match(quantity);
  if (number) return normalizeQuantity(number);
  // In expressions a decimal point, a ratio's colon or parentheses can
  // change the answer. Leave those for the learner to review.
  if (/\p{N}/u.test(text)) return text;
  // Signs that carry meaning (a minus, a percent, a plus, a slash) stay; sentence punctuation goes.
  return text.toLowerCase().replace(/[.,;:!?"“”„()[\]{}]/g, " ").replace(/\s+/g, " ").trim().replace(/^(the|a|an) (?=\S)/, "");
}

// How many letters have to change to turn one word into the other, given up on once it is more than `most`.
function distance(a, b, most) {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** "exact" | "close" | "different" | "empty" for what was typed. */
export function gradeTyped(typed, answer, accept = []) {
  const given = normalizeAnswer(typed);
  if (!given) return "empty";
  const expected = [answer, ...accept].map(normalizeAnswer).filter(Boolean);
  if (expected.includes(given)) return "exact";
  const near = expected.some((word) => {
    // A number is right or it is not: 41 is not nearly 42.
    if (/\p{N}/u.test(word) || /\p{N}/u.test(given)) return false;
    const most = word.length >= 9 ? 2 : word.length >= 5 ? 1 : 0;
    return (most > 0 && distance(given, word, most) <= most) || (word.length >= 4 && given.length <= word.length * 4 && ` ${given} `.includes(` ${word} `));
  });
  return near ? "close" : "different";
}

/** Whether an answer is short enough to be typed and marked by its words. Longer ones are recalled and marked by the learner. */
export const typeable = (answer) => { const text = normalizeAnswer(answer); return text.length > 0 && text.length <= 40 && text.split(" ").length <= 5; };
