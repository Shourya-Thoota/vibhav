import { CHAT_TOOLS } from "../chat/tool-calls.js";
import { TOOL_TO_CONNECTOR_MAP } from "./service.js";
import { toolRisk, destructiveReason } from "./tool-risk.js";

// Project the same schemas used by chat. Never advertise an adapter slug as a callable tool.
export function toolsForConnector(id) {
  return CHAT_TOOLS.filter(t => TOOL_TO_CONNECTOR_MAP[t.function.name] === id).map(({function: fn}) => {
    const risk = toolRisk(fn.name);
    return {
      name: fn.name, description: fn.description, risk, confirmation: risk !== "read",
      warning: destructiveReason(fn.name) || null, input: fn.parameters,
      output: { type: "object", required: ["kind", "content"], properties: { kind: { type: "string" }, content: { type: "string" } } },
    };
  });
}

export function withDirectory(connector) {
  const tools = toolsForConnector(connector.id);
  return { ...connector, tools: tools.map(({input, output, ...info}) => ({...info, fields: Object.keys(input?.properties || {})})) };
}
