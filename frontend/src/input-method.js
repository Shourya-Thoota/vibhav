// Only a matching key event or our speech session supplies positive evidence.
// A paste, IME, accessibility input or restored draft may have any origin.
export function nextInput(previous, addition, hasBase) {
  if (!hasBase) return addition;
  if (previous === "unknown" || addition === "unknown") return "unknown";
  return previous === addition ? previous : "mixed";
}
