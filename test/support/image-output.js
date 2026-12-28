import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import sharp from "sharp";

// Real image bytes and storage, with the provider replaced by a fixture.
process.env.UPLOAD_STORAGE_PATH = await mkdtemp(join(tmpdir(),"verified-output-"));
export const outputPng = await sharp({create:{width:72,height:48,channels:3,background:"#036"}}).png().toBuffer();
