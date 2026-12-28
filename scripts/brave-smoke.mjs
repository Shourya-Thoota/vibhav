// One explicitly approved batch. Never read production dotenv, contact a model,
// follow redirects, retry a request or print keys, queries or response bodies.
import {open, constants, mkdir} from "node:fs/promises";
import {homedir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {braveRequest,braveResults} from "../src/search/brave.js";

const live = process.argv[2] === "--approved-six-at-5000-micros";
const dir = join(homedir(),".config","vibhavgpt");
const batch = join(dir,"brave-six-20261213");
const queries = [
  ["biology", "photosynthesis thylakoid membranes biology OpenStax"],
  ["web", "NASA official Artemis mission overview"],
  ["scores", "Serie A results Inter Torino final scores today"],
  ["news", "latest international news today"],
  ["exam", "College Board SAT test dates official"],
  ["research", "oxygen diffusion alveoli capillaries physiology NCBI"],
];
let key = "fixture";
if (live) {
  const file = await open(join(dir,"brave-test.key"),constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid!==process.getuid() || stat.mode & 0o077 || stat.size>512) throw Error("Unsafe key file");
    key = (await file.readFile("utf8")).trim();
    if (!/^[!-~]{12,256}$/.test(key)) throw Error("Invalid key format");
  } finally {await file.close()}
  // Exclusive creation prevents an accidental second run even after a crash.
  await mkdir(batch,{mode:0o700});
}
let held = 0;
for (const [label,query] of queries) {
  const web = label==="web";
  const req = braveRequest(query,{key,web,timeRange:label==="news"?"day":undefined,
    domains:label==="scores"?["legaseriea.it","espn.com"]:undefined});
  if (held+5000>30000 || !["https://api.search.brave.com/res/v1/llm/context","https://api.search.brave.com/res/v1/web/search"].includes(req.url)) throw Error("Guard");
  held+=5000;
  if (!live) continue;
  let status = 0;
  try {
    const res = await fetch(req.url,{method:"POST",body:JSON.stringify(req.body),redirect:"error",
      headers:{"Content-Type":"application/json",...req.headers},signal:AbortSignal.timeout(15000)});
    status=res.status;
    if (!res.ok) throw Error();
    const {results}=braveResults(await res.json(),web);
    const pages=results.filter(r=>/^https?:\/\//.test(r.url) && (r.raw_content||r.content)?.trim());
    console.log({label,status,pages:pages.length,dated:pages.filter(r=>r.published_date).length,heldMicros:held});
    if (!pages.length) process.exitCode=1;
  } catch {
    console.error({label,status,heldMicros:held,stopped:true});
    process.exitCode=1;
    break;
  }
  await sleep(1200);
}
if (!live) console.log("Offline only. Maximum batch cost in USD micros",held);
