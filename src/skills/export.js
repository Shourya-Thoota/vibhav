import JSZip from "jszip";
import { validateArchiveEntry } from "./importer.js";
import { checkedResources } from "./service.js";

// No owner identifiers, history, local permissions or repository credentials.
export async function exportSkill(skill) {
  const zip = new JSZip();
  const lines = ["---"];
  for (const [key, value] of Object.entries({
    name: skill.name, description: skill.description, version: skill.version,
    image_style: skill.imageStyle, triggers: skill.triggers, requiredConnectors: skill.requiredConnectors,
  })) {
    if (Array.isArray(value)) {
      if (value.length) lines.push(key + ":", ...value.map(item => "  - " + JSON.stringify(String(item))));
    } else if (value) lines.push(key + ": " + JSON.stringify(value));
  }
  zip.file("SKILL.md", [...lines, "---", "", skill.instructions, ""].join("\n"));
  for (const file of checkedResources(skill.resources ?? [])) {
    zip.file(validateArchiveEntry(file.path), file.content, { createFolders: false });
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
