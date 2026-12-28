// Module hook for simulated-stripe.mjs (sandbox only): resolves the "stripe" package to the offline fake. Nothing else is touched.
const fake = new URL("./fake-stripe.mjs", import.meta.url).href;
export async function resolve(specifier, context, next) {
  if (specifier === "stripe") return { url: fake, shortCircuit: true };
  return next(specifier, context);
}
