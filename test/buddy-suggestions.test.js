// Consent-based buddy personalization (roadmap 20): what a buddy chat may offer to remember, and what it must leave alone. Offers come
// from fixed patterns on the person's own message, on their device, and nothing is saved here: the change is only ever sent by Remember.
import test from "node:test";
import assert from "node:assert/strict";
import { acceptBuddySuggestion, suggestBuddyPreference } from "../frontend/src/buddy/buddy-suggestions.js";
import { normalizeBuddyProfile, validateBuddyProfileChange } from "../frontend/src/buddy/buddy-profile.js";

const on = (fields = {}) => normalizeBuddyProfile({ enabled: true, suggest: true, ...fields });
const offered = (text, profile = on()) => { const offer = suggestBuddyPreference(text, profile); return offer ? `${offer.field}=${offer.value}` : null; };

test("nothing is offered unless both personalization and offers are on", () => {
  for (const profile of [null, {}, { enabled: true }, { suggest: true }, { enabled: false, suggest: true, interests: ["go"] }]) {
    assert.equal(suggestBuddyPreference("I love chess", profile), null, JSON.stringify(profile));
    assert.equal(acceptBuddySuggestion(profile, { field: "interests", value: "chess" }), null, "and a late yes saves nothing");
  }
  assert.equal(offered("I love chess"), "interests=chess");
});

test("plain statements about interests, goals, names and how the buddy should talk are noticed", () => {
  for (const [text, expected] of [
    ["I really love astronomy!", "interests=astronomy"],
    ["hey, I'm into indie games lately", "interests=indie games"],
    ["I’m a huge fan of the Lakers", "interests=Lakers"],
    ["School was fine and I like playing chess with Ravi", "interests=playing chess"],
    ["my favorite hobby is origami", "interests=origami"],
    ["I'm learning Spanish because it's fun", "goals=Learn Spanish"],
    ["I want to run a 5K, any tips?", "goals=Run a 5K"],
    ["I'm training for a marathon", "goals=Train for a marathon"],
    ["My goal this year is to read 20 books", "goals=Read 20 books"],
    ["That was too long. Keep your answers short please", "detail=brief"],
    ["your replies are too short", "detail=detailed"],
    ["tone it down a bit", "energy=calm"],
    ["more jokes please", "humor=silly"],
    ["fewer jokes please", "humor=gentle"],
    ["Call me Sam", "notes=Call me Sam."],
    ["hi! my name is priya", "notes=Call me Priya."],
  ]) assert.equal(offered(text), expected, text);
});

test("questions, other people's words, passing remarks and things that point at the chat are not turned into preferences", () => {
  for (const text of [
    "Do I like chess?", "I don't like chess", "I never liked chess", "If I love chess, what should I read?", "people say I love chess", "I'd like a sandwich", "would I enjoy skiing",
    "I like it", "I love you", "I like your hat", "I love how you explain", "I like this one", "I love when that happens", "I like short answers in class about nothing",
    "my essay is too long, help me cut it", "make this paragraph shorter", "I want to fix this bug", "I want to learn it", "call me back later", "my name is hard to spell",
    "Tell me a fun fact", "", "   ",
  ]) {
    const got = offered(text);
    assert.ok(got === null || (text.startsWith("I like short answers") && got === "detail=brief"), `${text} → ${got}`);
  }
});

test("a message that touches something private is left alone, whatever else it says", () => {
  for (const text of [
    "I love chess but I've been really depressed", "I'm trying to lose weight and I love running", "I love my girlfriend", "I'm into Christianity? no, I love church music", "I like beer",
    "I want to learn how to talk to my dad", "I love chess and I feel so alone", "I enjoy voting", "I'm into politics", "I want to finish paying my debt", "I like guns",
    "I love emailing me@mail.com", "my name is Sam, password hunter2",
  ]) assert.equal(offered(text), null, text);
});

test("what the person chose is respected: nothing already there is offered, a change says what it replaces, and No thanks sticks", () => {
  const profile = on({ interests: ["Chess"], goals: ["Learn Spanish"], detail: "detailed", notes: "Call me Sam." });
  assert.equal(offered("I love chess", profile), null);
  assert.equal(offered("I'm learning spanish", profile), null);
  assert.equal(offered("Call me Alex", profile), null, "their written name stands until they edit it");
  const offer = suggestBuddyPreference("keep it short", profile);
  assert.equal(offer.replaces, "Detailed");
  assert.equal(suggestBuddyPreference("keep it short", on()).replaces, "", "a default is not something they chose");
  assert.equal(suggestBuddyPreference("keep it short", profile, { dismissed: new Set([offer.id]) }), null);
  const full = on({ interests: ["a1", "b2", "c3", "d4", "e5", "f6", "g7", "h8"] });
  assert.equal(offered("I love chess", full), null, "no offer that could not be kept");
});

test("an accepted offer is worked out from the profile as it is now, and passes the API's own check", () => {
  const offer = suggestBuddyPreference("I love chess", on());
  assert.deepEqual(acceptBuddySuggestion(on({ interests: ["go"] }), offer), { interests: ["go", "chess"] }, "added to a list edited meanwhile, not written over it");
  assert.equal(acceptBuddySuggestion(on({ interests: ["CHESS"] }), offer), null);
  const name = suggestBuddyPreference("Call me Sam", on({ notes: "I like puns." }));
  assert.deepEqual(acceptBuddySuggestion(on({ notes: "I like puns." }), name), { notes: "I like puns. Call me Sam." });
  for (const text of ["I love chess", "keep it short", "Call me Sam", "I'm learning Spanish"]) {
    assert.equal(validateBuddyProfileChange(acceptBuddySuggestion(on(), suggestBuddyPreference(text, on()))).ok, true, text);
  }
});
