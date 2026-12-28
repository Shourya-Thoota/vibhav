// Called by "sandbox.sh resend-key" only, so the local sandbox can email real sign-in codes. Reads the key from this process's
// environment (RESEND_KEY, never an argument), proves Resend knows it with one read-only call, and only then writes it into the
// mode-600 sandbox.env. A sending-only key (recommended) is accepted: Resend answers that call with "restricted_api_key". Prints a
// verdict, never the value.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { SANDBOX_ENV } from "./guard.mjs";

const file = process.env.ENV_FILE || SANDBOX_ENV;
const key = process.env.RESEND_KEY ?? "";
delete process.env.RESEND_KEY;
if (!/^re_[A-Za-z0-9_]+$/.test(key)) {
  console.error("That is not a Resend API key (it starts with re_). Nothing was saved.");
  process.exit(1);
}
const response = await fetch("https://api.resend.com/domains", {
  redirect: "error", signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${key}` },
}).catch(() => null);
const body = await response?.json().catch(() => null);
const sendingOnly = response?.status === 401 && body?.name === "restricted_api_key";
if (!response?.ok && !sendingOnly) {
  console.error(`Resend did not accept this key (HTTP ${response?.status ?? "no answer"}). Nothing was saved.`);
  process.exit(1);
}
let text = readFileSync(file, "utf8");
const pattern = /^RESEND_API_KEY=.*$/m;
text = pattern.test(text) ? text.replace(pattern, () => `RESEND_API_KEY=${key}`) : `${text.replace(/\n?$/, "\n")}RESEND_API_KEY=${key}\n`;
writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
renameSync(`${file}.tmp`, file);
console.log(`Saved. Resend accepted the key (${sendingOnly ? "sending-only" : "full access; a sending-only key is enough"}).`);
