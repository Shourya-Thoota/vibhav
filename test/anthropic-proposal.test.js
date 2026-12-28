import test from "node:test";
import assert from "node:assert/strict";
import { assessCandidate, proposal } from "../src/models/anthropic-proposal.js";
import { marketplaceCandidate } from "../src/models/marketplace.js";

test("candidate evaluation cannot enable a model or borrow another route's privacy evidence", () => {
  for (const {id} of proposal) {
    assert.equal(marketplaceCandidate(id),null);
    const model = {id,architecture:{input_modalities:["text","image"]}};
    const row = {model_id:id,tag:"example",provider_name:"Mock",context_length:1000000,max_completion_tokens:128000,supported_parameters:["tools","reasoning"],pricing:{prompt:"0.000004",completion:"0.000020"}};
    const check = evidence => assessCandidate(id,[model],[row],evidence,{inputTokens:10000,outputTokens:1000});
    assert.equal(check([row]).enabled,false);
    if (id.endsWith("fable-5.2")) {
      assert.equal(check([row]).reason,"mandatory-retention");
      continue;
    }
    assert.equal(check([{...row, model_id:"different"}]).options.length,0);
    assert.equal(check([{...row, tag:"another"}]).options.length,0);
    assert.equal(check([row]).options[0].estimate.rawCostMicros,60000);
    assert.equal(check([row]).options[0].estimate.chargedMicros,66000);
  }
});
