// Offline only. Emit additive targets for CONNECTOR_KILL_SWITCHES on the old release.
// The app and gateway may use different names. Include helper mutations too.
import { readFileSync } from "node:fs";

const matrix = readFileSync(new URL("../docs/security/connector-certification.csv", import.meta.url), "utf8");
const restricted = matrix.trim().split("\n").slice(1).map(line => line.split(","))
  .filter(row => row[6] === "unmapped" && row[8].startsWith("blocked-"));
if (restricted.length !== 36 || restricted.filter(row => row[8] === "blocked-destructive").length !== 13) {
  throw new Error("Review the release inventory before preparing containment.");
}
const targets = new Set(["github_commit_files", "github_create_a_reference"]);
for (const [, name, operation] of restricted) {
  targets.add(name);
  targets.add(operation.toLowerCase());
}
const plan = [...targets].sort().map(name => "tool:" + name);
if (plan.some(target => !/^tool:[a-z0-9_]{1,120}$/.test(target))) throw new Error("Invalid target");
console.log(plan.join(","));
