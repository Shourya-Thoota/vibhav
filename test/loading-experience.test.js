import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Batch 3B #32: one small branded loading mark and skeletons replace the bouncing dots and the morphing orb, and nothing fakes progress.
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the bouncing dots are gone and loading states use the branded mark and skeletons", () => {
  const app = read("../frontend/src/App.jsx");
  const typing = read("../frontend/src/components/Typing.jsx");
  const css = read("../frontend/src/styles.css");
  assert.doesNotMatch(app + typing + css, /TypingDots|typing-dots|typing-bob/);
  assert.match(app, /<ConversationSkeleton \/>/);
  assert.match(app, /<ListSkeleton label="Loading memory" \/>/);
  assert.match(app, /<MeterSkeleton label="Loading usage" \/>/);
  assert.match(app, /<WorkspaceLoading \/>/);
  const buddy = read("../frontend/src/buddy/BuddyCompanion.jsx");
  assert.doesNotMatch(buddy, /buddy-chat__dots/);
  assert.match(buddy, /className="buddy-chat__loader" role="status"/);
});

test("the thinking pill's mark is a small ring, not a morphing blob", () => {
  const css = read("../frontend/src/components/ui/thinking-tool.css");
  assert.doesNotMatch(css, /thinking-wave|--shape-blob|radial-gradient\(circle at 35% 25%/);
  assert.match(css, /\.thinking-tool__orb\{[^}]*width:14px;height:14px/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.thinking-tool__orb\[data-active\]\{animation:none\}\}/);
  const catalog = read("../frontend/src/components/catalog/catalog.css");
  assert.match(catalog, /\.catalog-spinner \{[^}]*width: 18px;/);
});

test("loading motion stops under reduced motion", () => {
  const css = read("../frontend/src/styles.css");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.vg-loader \{ animation: none;[^}]*\}\s*\.vg-skeleton \{ animation: none; \}/);
  const buddy = read("../frontend/src/buddy/buddy.css");
  assert.match(buddy, /@media \(prefers-reduced-motion: reduce\) \{ \.buddy-chat__loader \{ animation: none; \} \}/);
});

test("connector sign-in shows what it is actually waiting for", () => {
  const ext = read("../frontend/src/components/extensions/Extensions.jsx");
  // The card's action turns into a spinner that names what it waits for...
  assert.match(ext, /aria-label=\{`\$\{op === "waiting" \? "Waiting for sign-in to" : "Connecting"\} \$\{name\}`\}><Loader2/);
  // ...and the details panel's button says it in words.
  const detail = read("../frontend/src/components/extensions/ConnectorDetail.jsx");
  assert.match(detail, /<span>\{op === "waiting" \? "Waiting for sign-in…" : op === "connecting" \? "Connecting…"/);
});
