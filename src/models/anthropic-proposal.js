// Evaluation only. Deliberately absent from MARKETPLACE_ROUTES and the picker.
// Rates are for reviewing the proposal only. Billing must always use fresh route evidence.
import { capabilityCheck, livePriceFromEvidence, thirdPartyCharge, rawCostMicrosFromPrice } from "./marketplace.js";

export const proposal = Object.freeze([
  { id: "anthropic/claude-haiku-5.5", plan: "plus" },
  { id: "anthropic/claude-sonnet-5.5", plan: "pro" },
  { id: "anthropic/claude-opus-5.5", plan: "max" },
  { id: "anthropic/claude-fable-5.2", plan: null },
].map(item => Object.freeze(item)));

export function assessCandidate(id, catalog, endpoints, zeroRetention, usage) {
  const candidate = proposal.find(item => item.id === id);
  const model = catalog.find(item => item.id === id);
  if (!candidate || !model) return { enabled: false, reason: "unknown" };
  if (!candidate.plan) return { enabled: false, reason: "mandatory-retention" };
  const options = endpoints.flatMap(endpoint => {
    if (!endpoint.tag || !zeroRetention.some(e => e.model_id === id && e.tag === endpoint.tag && e.provider_name === endpoint.provider_name)) return [];
    const capabilities = capabilityCheck({ inputModalities:model.architecture?.input_modalities, hostParameters:endpoint.supported_parameters, contextLength:endpoint.context_length });
    const price = livePriceFromEvidence({endpoint});
    if (!capabilities.ok || !endpoint.supported_parameters?.includes("reasoning") || !price || !endpoint.max_completion_tokens) return [];
    const cost = rawCostMicrosFromPrice(price,usage);
    if (!Number.isSafeInteger(cost) || cost < 0) return [];
    return [{host:endpoint.provider_name, tag:endpoint.tag, capabilities, maxOutput:endpoint.max_completion_tokens, estimate:thirdPartyCharge(cost)}];
  });
  return { enabled:false, plan:candidate.plan, options, reason: options.length ? "requires-review" : "no-verified-candidate" };
}
