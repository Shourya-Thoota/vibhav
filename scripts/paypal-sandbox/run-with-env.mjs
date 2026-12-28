// Runs one command with sandbox.env applied, without a shell: dotenv parses the file (so JSON values such as PAYPAL_SUBSCRIPTION_PLANS keep
// their quotes and nothing in a value is ever executed), its values override anything inherited from the caller's environment (so an exported
// DATABASE_URL or PAYPAL_* in your shell cannot leak in), and DOTENV_CONFIG_PATH points the app's own dotenv at the same file, never the
// repository's .env. The isolation guard has already checked this file before sandbox.sh calls this.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import dotenv from "dotenv";
import { SANDBOX_ENV } from "./guard.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("Usage: run-with-env.mjs <command> [args...]");
  process.exit(2);
}
const values = dotenv.parse(readFileSync(SANDBOX_ENV));
const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, ...values, DOTENV_CONFIG_PATH: SANDBOX_ENV } });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 1));
