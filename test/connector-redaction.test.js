import { test } from "node:test";
import assert from "node:assert/strict";
import { connectorResultContent } from "../src/connectors/tool-result.js";

test("credential fields are removed from both single records and nested results", () => {
  const data = { title:"Visible", nested:[{ apiKey:"hidden", refresh_token:"hidden", Cookie:"hidden" }],
    text:"Bearer hidden", url:"https://example.org/?sig=hidden", nextPageToken:"page2" };
  for (const input of [data, JSON.stringify(data), {data:JSON.stringify(data)}]) {
    const result = connectorResultContent(input,"Example");
    assert.match(result,/Visible/);
    assert.match(result,/page2/);
    assert.doesNotMatch(result,/hidden/);
  }
});
