// Builds Anthropic's mark for the model picker (frontend/public/brand/providers/anthropic.png),
// 128x128 monochrome black-on-transparent PNG matching openai.png and zai.png.
// Run: node scripts/build-anthropic-mark.mjs
import sharp from "sharp";

const SIZE = 128;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 24 24">
  <path fill="#000" d="M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z"/>
</svg>`;

await sharp(Buffer.from(svg))
  .resize(SIZE, SIZE, { kernel: "lanczos3" })
  .png({ compressionLevel: 9 })
  .toFile(new URL("../frontend/public/brand/providers/anthropic.png", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

console.log("Anthropic mark built: frontend/public/brand/providers/anthropic.png");
