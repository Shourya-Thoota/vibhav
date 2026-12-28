// Turn a connector or one tool off (or back on) for every account, without a deploy (src/connectors/kill-switch.js). Running servers pick
// the change up within 15 seconds. It writes only connector_kill_switches, which holds no user data.
//
//   node scripts/connector-kill-switch.mjs list
//   node scripts/connector-kill-switch.mjs off connector:slack "provider outage"
//   node scripts/connector-kill-switch.mjs off tool:gmail_send_email "investigating"
//   node scripts/connector-kill-switch.mjs on connector:slack
//
// DATABASE_URL must point at the database the servers use.
import { isKillSwitchTarget, listKillSwitches, setKillSwitch } from "../src/connectors/kill-switch.js";
import { pool } from "../src/db/client.js";

const [command, target, ...reasonWords] = process.argv.slice(2);
const usage = "Usage: node scripts/connector-kill-switch.mjs list | off <connector:id|tool:name> [reason] | on <connector:id|tool:name>";

try {
  if (command === "list") {
    const rows = await listKillSwitches();
    if (!rows.length) console.log("No switches set: every connector and tool is on.");
    for (const row of rows) console.log(`${row.disabled ? "OFF" : "on "}  ${row.target}${row.reason ? `  (${row.reason})` : ""}  updated ${new Date(row.updatedAt).toISOString()}`);
  } else if ((command === "off" || command === "on") && isKillSwitchTarget(target)) {
    await setKillSwitch(target, { disabled: command === "off", reason: reasonWords.join(" ") || null });
    console.log(`${target} is now ${command === "off" ? "OFF" : "on"}. Servers pick this up within 15 seconds.`);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} finally {
  await pool?.end?.().catch(() => {});
}
