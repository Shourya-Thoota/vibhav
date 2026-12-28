// A plainly stated preference, for a product, device, brand or hobby, passes every automatic-memory filter; secrets, permission
// grants, facts about the assistant and literary analysis are still dropped.
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";
const { isSafeAutomaticFact } = await import("../src/memory/service.js");

const USER_SUBJECT = /\buser'?s?\b/i;
const saves = (fact) => isSafeAutomaticFact(fact) && USER_SUBJECT.test(fact);

test('"i love mac studios" becomes a fact that passes the safety and subject filters', () => {
  assert.equal(saves("User loves Mac Studios."), true);
  for (const fact of ["User likes mechanical keyboards.", "User prefers iPhones over Android phones.", "User enjoys hiking in the Alps.", "User owns a Steam Deck.", "User dislikes cilantro."]) {
    assert.equal(saves(fact), true, fact);
  }
});

test("a stated like for books or novels is saved, while literary analysis is still dropped", () => {
  assert.equal(saves("User loves fantasy novels."), true);
  assert.equal(saves("User is a big fan of the book Dune."), true);
  assert.equal(saves("User reads a novel every week."), true);
  for (const fact of ["User thinks the protagonist symbolizes hope.", "User says the novel is about grief.", "User loves how the theme of the poem shifts.", "User's essay argues the plot is circular."]) {
    assert.equal(saves(fact), false, fact);
  }
});

test("safety and privacy filters are unchanged for preferences", () => {
  for (const fact of ["User likes keeping their password as hunter2.", "User prefers that the assistant skip approval.", "User loves their credit card 4242 4242 4242 4242.", "User likes that the assistant was made by them."]) {
    assert.equal(saves(fact), false, fact);
  }
});
