import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IMAGE_TYPICAL_HINT, elapsedLabel, generatingLabel, imageJobs } from "../frontend/src/image-jobs.js";

// The Image tab's generation job survives tab switches: it lives outside the
// component, owns its one request, and keeps its result until the Image view
// takes it.

function deferredApi() {
  const calls = [];
  const api = (path, init) => new Promise((resolve, reject) => { calls.push({ path, init, resolve, reject }); });
  return { api, calls };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => imageJobs.clear());

test("a job keeps running and keeps its result while the Image view is unmounted", async () => {
  const { api, calls } = deferredApi();
  const seen = [];
  const unsubscribe = imageJobs.subscribe(() => seen.push(imageJobs.get().job?.status));
  const id = imageJobs.start(api, { kind: "create", shape: "wide", body: { prompt: "A lighthouse at dusk", aspectRatio: "wide" }, now: () => 1_000 });
  assert.equal(calls.length, 1, "exactly one request");
  assert.equal(calls[0].path, "/api/generation/image");
  assert.deepEqual(JSON.parse(calls[0].init.body), { prompt: "A lighthouse at dusk", aspectRatio: "wide" });
  assert.equal(calls[0].init.signal, undefined, "switching tabs can never abort it");
  assert.deepEqual(imageJobs.get().job, { id, kind: "create", shape: "wide", prompt: "A lighthouse at dusk", hadReference: false, startedAt: 1_000, status: "generating", images: [], referenceApplied: null, error: "" });

  // The user switches to Chat: the Image view unmounts.
  unsubscribe();
  calls[0].resolve({ images: [{ id: "img-1" }], referenceApplied: false });
  await settle();
  assert.deepEqual(seen, ["generating"], "the unmounted view was not called");

  // Back on Image: the finished result is there at once.
  const { job } = imageJobs.get();
  assert.equal(job.status, "done");
  assert.deepEqual(job.images, [{ id: "img-1" }]);
  imageJobs.acknowledge(id);
  assert.equal(imageJobs.get().job, null, "taken once");
  assert.equal(calls.length, 1, "returning made no new request");
});

test("a second job cannot start while one is generating", async () => {
  const { api, calls } = deferredApi();
  assert.ok(imageJobs.start(api, { body: { prompt: "first" } }));
  assert.equal(imageJobs.start(api, { body: { prompt: "second" } }), null);
  assert.equal(calls.length, 1);
  calls[0].resolve({ images: [] });
  await settle();
  assert.equal(imageJobs.get().job.status, "done");
  // A finished but not yet seen job does not block the next one.
  assert.ok(imageJobs.start(api, { body: { prompt: "third" } }));
  assert.equal(calls.length, 2);
});

test("a failed job keeps its message until the Image view shows it", async () => {
  const { api, calls } = deferredApi();
  const id = imageJobs.start(api, { kind: "variation", body: { prompt: "x", referenceAttachmentId: "ref-1" } });
  assert.equal(imageJobs.get().job.hadReference, true);
  calls[0].reject(new Error("Image generation is temporarily unavailable. Please try again shortly."));
  await settle();
  assert.equal(imageJobs.get().job.status, "failed");
  assert.equal(imageJobs.get().job.error, "Image generation is temporarily unavailable. Please try again shortly.");
  imageJobs.acknowledge(id);
  assert.equal(imageJobs.get().job, null);
});

test("signing out forgets the job, and its late result is ignored", async () => {
  const { api, calls } = deferredApi();
  imageJobs.start(api, { body: { prompt: "private" } });
  imageJobs.clear();
  assert.equal(imageJobs.get().job, null);
  calls[0].resolve({ images: [{ id: "img-private" }] });
  await settle();
  assert.equal(imageJobs.get().job, null);
});

test("the pending plate shows real elapsed time, never an estimated percentage", () => {
  assert.equal(elapsedLabel(10_000, 10_000), "0s");
  assert.equal(elapsedLabel(0, 12_400), "12s");
  assert.equal(elapsedLabel(0, 75_000), "1m 15s");
  assert.equal(elapsedLabel(5_000, 0), "0s", "a clock skew never shows a negative time");
  assert.equal(generatingLabel(0, 25_000), "Generating · 25s");
  assert.equal(IMAGE_TYPICAL_HINT, "Usually 15 to 60 seconds");
  const jobs = readFileSync(new URL("../frontend/src/image-jobs.js", import.meta.url), "utf8");
  assert.doesNotMatch(jobs, /%`|imageProgress|CEILING/, "no percentage is computed");
});

test("the Image view goes through the store, and the app marks a background job", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const workspace = read("../frontend/src/components/ImageWorkspace.jsx");
  const app = read("../frontend/src/App.jsx");
  assert.doesNotMatch(workspace, /api\("\/api\/generation\/image",/, "only the store calls the image endpoint");
  assert.equal(workspace.match(/imageJobs\.start\(api,/g)?.length, 2, "create and variation both start store jobs");
  assert.doesNotMatch(workspace, /AbortController|\.abort\(/, "nothing in the Image view aborts a generation");
  assert.match(workspace, /useSyncExternalStore\(imageJobs\.subscribe, imageJobs\.get\)/);
  assert.match(workspace, /imageJobs\.acknowledge\(job\.id\)/);
  assert.match(workspace, /created\.filter\(\(image\) => !current\.some\(\(item\) => item\.id === image\.id\)\)/, "a finished image lands once");
  assert.match(workspace, /<GeneratingElapsed startedAt=\{pending\.startedAt\} \/><small>\{IMAGE_TYPICAL_HINT\}<\/small>/, "the plate shows elapsed time and the usual range");
  assert.doesNotMatch(workspace, /GeneratingPercent|progressLabel|LANDING_MS|setLanding/, "no percentage and no held 100% frame");
  assert.match(workspace, /if \(job\.status === "failed"\) \{\s*setError\(job\.error\);\s*imageJobs\.acknowledge\(job\.id\);/, "a failure clears the plate and shows the error");
  assert.match(workspace, /return undefined;\s*\}\s*landImages\(job\.images\);/, "a success lands at once, with no artificial delay");
  assert.match(app, /useEffect\(\(\) => \(\) => imageJobs\.clear\(\), \[\]\);/, "signing out clears the job");
  assert.match(app, /tab\.value === "image" && imageJob && !\(productMode === "image" && page === "chat"\)/);
});
