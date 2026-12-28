// The External models slide of the homepage showcase: it shows no markup figure (owner request, 2026-11-22) and, since 2026-11-27, no
// "Available providers" line either, so no slide names an AI company. The model picker's own catalog (model-marketplace.js) is untouched
// and still lists its makers. The billing itself is untouched; its disclosure stays on Pricing, in the credits copy and in the Terms
// (THIRD_PARTY_BILLING_NOTE).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import * as showcaseData from "../frontend/src/orbit-showcase-data.js";
import { THIRD_PARTY_BILLING_NOTE, THIRD_PARTY_MODELS, THIRD_PARTY_PROVIDERS } from "../frontend/src/model-marketplace.js";
import { MARKETPLACE_ROUTES } from "../src/models/marketplace.js";

const MODES = [null, "off", "expiry", "carry"];
// Words the slide must not use about price: no markup figure, and no claim that the models cost nothing extra.
const PRICE_CLAIMS = /markup|mark-up|10\s?%|at cost|no markup|for free|\bfree\b|upcharge|surcharge/i;
// AI companies and models, as the vendor guard spells them (test/vendor-names-guard.test.js), plus the makers' public names.
const VENDOR = /\b(openai|open ai|anthropic|claude|chatgpt|gpt-[0-9o][\w.-]*|moonshot|kimi|gemini|google|deepseek|qwen|alibaba|mistral|mixtral|llama|meta ai|xai|grok|nvidia|nemotron|zhipu|z\.ai|glm-[0-9][\w.-]*|cohere|command-a)\b/i;

const { externalAvailability, orbitSlides } = showcaseData;
const external = (mode) => orbitSlides(mode).find((slide) => slide.id === "external");

test("External models shows the owner's copy and no markup figure, in every credits mode", () => {
  for (const mode of MODES) {
    const slide = external(mode);
    assert.equal(slide.overview, "Explore additional models from leading AI providers. Availability varies by model and subscription plan.");
    assert.equal(slide.allowance, "Uses AI credits. Credit usage varies by model.", `${mode}: the one shared line`);
    const shown = [slide.eyebrow, slide.badge.label, slide.availability, slide.overview, slide.allowance, slide.alt, ...slide.bestFor].join(" ");
    assert.doesNotMatch(shown, PRICE_CLAIMS, `${mode}: no markup figure and no "at cost" or "free" claim`);
  }
});

test("the billing disclosure itself is unchanged: it still states the terms where it is shown (Pricing, credits copy, Terms)", () => {
  assert.equal(THIRD_PARTY_BILLING_NOTE, "Third-party models are billed per turn at the provider's cost plus 10%, in credits.");
});

test("plan availability is read from each external model's own floor, not assumed to be every paid plan", () => {
  const floors = new Set(THIRD_PARTY_MODELS.map((model) => model.minPlan));
  assert.ok(!floors.has("free"), "no external model is on Free");
  assert.equal(externalAvailability(), "Available from Plus; some models need Pro or Max");
  assert.ok(floors.has("plus") && floors.has("pro") && floors.has("max"), "the line names exactly the floors the catalog uses");
  assert.equal(external("carry").availability, externalAvailability());
});

test("External models lists no providers; the picker's own catalog still names its makers", () => {
  for (const mode of MODES) assert.equal(external(mode).providers, undefined, `${mode}: no provider list`);
  assert.equal("externalProviderNames" in showcaseData, false, "the helper is gone");
  // The model picker is not touched: its third-party lineup still has makers, each with a model the server can route.
  const makers = new Set(THIRD_PARTY_MODELS.map((model) => THIRD_PARTY_PROVIDERS.find((p) => p.id === model.provider)?.maker));
  assert.ok(makers.size > 0 && !makers.has(undefined), "every picker model has a maker");
  assert.ok(THIRD_PARTY_MODELS.some((model) => MARKETPLACE_ROUTES[model.id]), "the picker still routes its models");
});

test("no slide carries a provider or names a vendor, so no house-tier mapping is revealed", () => {
  for (const mode of MODES) {
    for (const slide of orbitSlides(mode)) {
      assert.equal(slide.providers, undefined, `${slide.id}: no provider list`);
      const text = [slide.title, slide.subtitle, slide.eyebrow, slide.label, slide.alt, slide.badge.label, slide.availability, slide.overview, slide.allowance, ...slide.bestFor].join(" ");
      assert.doesNotMatch(text, VENDOR, `${slide.id}: names no AI company or model`);
    }
  }
});

const built = fs.existsSync(path.resolve("frontend/dist/home/index.html"));
test("built homepage: no 10% markup, no provider line in the static HTML, and no vendor name anywhere in the showcase", { skip: !built && "frontend/dist is not built" }, () => {
  const html = fs.readFileSync(path.resolve("frontend/dist/home/index.html"), "utf8");
  assert.doesNotMatch(html, /10% markup/);
  const stage = html.match(/<div class="orbits__stage"[^>]*>([\s\S]*?)<\/div>\s*<\/section>/)[1];
  assert.doesNotMatch(html, /Available providers|orbits__providers/, "no provider line");
  assert.doesNotMatch(stage.replace(/<[^>]*>/g, " "), VENDOR, "the showcase names no AI company or model");
  assert.doesNotMatch(stage.replace(/<[^>]*>/g, " "), PRICE_CLAIMS.source.includes("free") ? /markup|10%/i : PRICE_CLAIMS);
});
