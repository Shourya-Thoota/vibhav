import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import sharp from "sharp";
import {brandForImage,brandedImage} from "../src/generation/brand-image.js";
import {isImageGenerationRequest} from "../src/chat/tool-calls.js";
import {unsupportedAction,holdActionText} from "../src/chat/action-evidence.js";
import {outputPng} from "./support/image-output.js";

test("only real receipts can confirm an action", () => {
  for (const reply of ["I fixed it.", "I'll fix it, please.", "I am generating it now.",
    "I’ve made the changes.", "Here's the updated image.", "[IMAGE_GENERATED]",
    "Done!", "I’ve sent that email.", "Your message was delivered.", "Your project is deployed.",
    "[Download](sandbox:/fake.docx)", "I created the file.", "I ran the tests."]) {
    assert.ok(unsupportedAction(reply,"Go ahead."),reply);
    assert.ok(holdActionText(reply),reply);
  }
  for (const reply of ["I could not read your channel.", "Here is the summary of your notes."]) {
    assert.equal(unsupportedAction(reply,"Read the notes."),false);
    assert.equal(holdActionText(reply),false);
  }
});

test("branded requests route to the generator, explicit omissions win and missing marks fail closed", async () => {
  assert.ok(isImageGenerationRequest("Design a VibhavGPT poster"));
  assert.equal(isImageGenerationRequest("Explain how to design a VibhavGPT poster"),false);
  assert.equal(brandForImage("Remove the logo", "VibhavGPT"),null);
  assert.equal(brandForImage("Fix it","VibhavGPT poster"),"vibhavgpt");
  await assert.rejects(brandedImage(()=>assert.fail("no generation"),{},"unknown-brand"),{code:"brand-asset-missing"});
});

test("official PNG is included where supported and composed from bundled pixels with either engine", async () => {
  const logo=await readFile(new URL("../frontend/public/brand/vibhavgpt-logo.png",import.meta.url));
  const source={buffer:outputPng,mimeType:"image/png"};
  const stamp=await sharp(logo).resize(9,9).png().toBuffer();
  const expected=await sharp(outputPng).composite([{input:stamp,left:61,top:37}]).raw().toBuffer();
  for (const maxReferences of [1,3]) {
    const result=await brandedImage(async options=>{
      assert.equal(options.referenceImages[0],source);
      assert.equal(options.referenceImages.length,maxReferences===1 ? 1 : 2);
      if(maxReferences===3) assert.deepEqual(options.referenceImages[1].buffer,logo);
      assert.match(options.prompt,/Do not draw or invent/);
      return {referenceApplied:true,buffer:outputPng};
    },{prompt:"Edit",referenceImage:source,imageModel:{maxReferences}},"vibhavgpt");
    assert.deepEqual(await sharp(result.buffer).raw().toBuffer(),expected);
  }
});

test("read claims require evidence for the named service", () => {
  const reads=new Set(["Microsoft Outlook"]);
  assert.equal(unsupportedAction("I checked your Gmail.", "Check both", reads),true);
  assert.equal(unsupportedAction("I checked your Outlook.", "Check both", reads),false);
  assert.equal(unsupportedAction("I checked Outlook. I also checked Gmail. I checked Gmail.", "Check both", reads),true);
  assert.equal(unsupportedAction("I sent your email.", "Check both", reads),true);
});
