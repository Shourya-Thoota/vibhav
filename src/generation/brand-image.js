import { readFile } from "node:fs/promises";
import sharp from "sharp";

const brand = /\b(?:vibhav\s*gpt|vibhav\s*os)\b/i;
const omit = /\b(?:remove|erase|delete|without|no|omit|avoid)\b[^.!?]{0,45}\b(?:logo|branding|mark|watermark)s?\b/i;

export function brandForImage(request, source = "") {
  if (omit.test(request)) return null;
  const context = /\b(?:vibhav\s*gpt|vibhav\s*os)\b/i.test(request) ? request : source;
  if (omit.test(context)) return null;
  return brand.test(context) ? "vibhavgpt" : null;
}

// Preserve the original edit input on single-reference engines. The final mark
// is always composited from bundled pixels, never drawn by the model.
export async function brandedImage(generate, options, brandId) {
  if (!brandId) return generate(options);
  if (brandId !== "vibhavgpt") {
    throw Object.assign(new Error("There is no verified logo for that brand in the brand assets. I couldn’t create a branded image."), { status: 422, code: "brand-asset-missing" });
  }
  const logo = await readFile(new URL("../../frontend/public/brand/vibhavgpt-logo.png", import.meta.url)).catch(() => {
    throw Object.assign(new Error("The official VibhavOS logo is unavailable. I couldn’t create a branded image."), {status:503,code:"brand-asset-missing"});
  });
  const references = [...(options.referenceImages ?? (options.referenceImage ? [options.referenceImage] : []))];
  if (references.length < (options.imageModel?.maxReferences ?? 1)) references.push({buffer:logo,mimeType:"image/png"});
  const direction = "Remove existing logos. Do not draw or invent any company marks. Leave the bottom right clear for the official logo, which will be placed separately.";
  const result = await generate({
    ...options, referenceImages: references,
    prompt: options.preparePrompt ? options.prompt : options.prompt + "\n" + direction,
    ...(options.preparePrompt ? {preparePrompt: async input => (await options.preparePrompt(input)) + "\n" + direction} : {}),
  });
  if (!result.referenceApplied) throw Object.assign(new Error("The image provider did not apply the reference."), {status:502,code:"image-edit-failed"});
  try {
    if (!Buffer.isBuffer(result.buffer) || !result.buffer.length) throw new Error();
    const image = sharp(result.buffer, {failOn:"warning",limitInputPixels:4096*4096});
    const {width,height,format} = await image.metadata();
    if (!width || !height || format !== "png") throw new Error();
    const side = Math.max(1, Math.round(Math.min(width,height)*0.18));
    const margin = Math.round(side/5);
    const stamp = await sharp(logo).resize(side,side,{fit:"contain",background:"#00000000"}).png().toBuffer();
    const buffer = await image.composite([{input:stamp,left:width-side-margin,top:height-side-margin}]).png().toBuffer();
    return {...result, buffer};
  } catch {
    throw Object.assign(new Error("The branded image could not be processed. No image was attached."), {status:502,code:"invalid-image-output"});
  }
}
