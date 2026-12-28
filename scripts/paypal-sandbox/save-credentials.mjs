// Called by "sandbox.sh credentials" only. Reads the sandbox app's Client ID and Secret from this process's environment (PP_ID,
// PP_SECRET; never arguments, which other users can see), proves they are sandbox credentials by asking PayPal's sandbox for a token,
// and only then writes them into the mode-600 sandbox.env. Prints a verdict, never a value.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { SANDBOX_ENV } from "./guard.mjs";

const file = process.env.ENV_FILE || SANDBOX_ENV;
const id = process.env.PP_ID ?? "";
const secret = process.env.PP_SECRET ?? "";
delete process.env.PP_ID;
delete process.env.PP_SECRET;
if (!id || !secret) { console.error("Both values are needed; nothing was changed."); process.exit(1); }
if (/\s|=/.test(id) || /\s/.test(secret)) { console.error("A value contains spaces or '='; copy it again. Nothing was changed."); process.exit(1); }

const response = await fetch("https://api-m.sandbox.paypal.com/v1/oauth2/token", {
  method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
  headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
  body: "grant_type=client_credentials",
}).catch(() => null);
if (!response?.ok) {
  console.error(`PayPal's sandbox did not accept these credentials (HTTP ${response?.status ?? "no answer"}). Check they are the Sandbox app's, not Live. Nothing was saved.`);
  process.exit(1);
}
let text = readFileSync(file, "utf8");
for (const [name, value] of [["PAYPAL_CLIENT_ID", id], ["PAYPAL_CLIENT_SECRET", secret]]) {
  const pattern = new RegExp(`^${name}=.*$`, "m");
  text = pattern.test(text) ? text.replace(pattern, () => `${name}=${value}`) : `${text.replace(/\n?$/, "\n")}${name}=${value}\n`;
}
writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
renameSync(`${file}.tmp`, file);
console.log("Saved. PayPal's sandbox accepted the credentials. Live PayPal was never contacted.");
