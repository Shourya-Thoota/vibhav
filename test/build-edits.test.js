// Batch 5 units: targeted follow-up edits, photo resolution and preview inlining, pre-save checks, and when the chat follows new content.

import test from "node:test";
import assert from "node:assert/strict";
import { applyBuildEdits, replaceOnce } from "../src/build/edits.js";
import { CREDITS_PATH, inlinePreviewImages, missingPhotosNote, placeholderImage, resolveStockImages, setStockFetch } from "../src/build/stock-images.js";
import { evaluateBuildReply } from "../src/build/evaluate.js";
import { BUILD_REPAIRABLE_CODES, buildFailureReply, buildRepairInstruction } from "../src/build/artifacts.js";
import { FOLLOW_SLACK_PX, nextFollowing } from "../frontend/src/chat-follow.js";
import { openverseStub } from "./fixtures/jean-jeans.js";

const base = { kind: "web", entry: "index.html", files: [
  { path: "index.html", content: "<h1>Shop</h1>\n<p>Hello</p>\n<script src=\"app.js\"></script>" },
  { path: "app.js", content: "const a = 1;\nconst b = 2;\n" },
  { path: "styles.css", content: "body { color: red; }" },
] };
const files = (text) => [...text.matchAll(/<<<FILE path="([^"]+)">>>\n([\s\S]*?)\n<<<END FILE>>>/g)].map((m) => ({ path: m[1], content: m[2] }));

test("an edit changes only the text it names; every other file is kept as it was", () => {
  const out = applyBuildEdits('Changed b.\n<<<EDIT path="app.js">>>\n<<<FIND>>>\nconst b = 2;\n<<<REPLACE>>>\nconst b = 3;\n<<<END EDIT>>>', base);
  assert.equal(out.error, undefined);
  const result = files(out.text);
  assert.deepEqual(result.map((f) => f.path).sort(), ["app.js", "index.html", "styles.css"]);
  assert.equal(result.find((f) => f.path === "app.js").content, "const a = 1;\nconst b = 3;\n");
  assert.equal(result.find((f) => f.path === "styles.css").content, "body { color: red; }");
  assert.match(out.text, /^Changed b\.\n\n<<<PROJECT kind="web" entry="index.html">>>/);
});

test("several pairs apply in order; FILE writes and DELETE removes; files can be added", () => {
  const reply = [
    '<<<EDIT path="index.html">>>', "<<<FIND>>>", "<h1>Shop</h1>", "<<<REPLACE>>>", "<h1>Store</h1>", "<<<FIND>>>", "<p>Hello</p>", "<<<REPLACE>>>", "<p>Welcome</p>", "<<<END EDIT>>>",
    '<<<DELETE path="styles.css">>>', '<<<FILE path="theme.css">>>', "body { color: blue; }", "<<<END FILE>>>",
  ].join("\n");
  const result = files(applyBuildEdits(reply, base).text);
  assert.deepEqual(result.map((f) => f.path).sort(), ["app.js", "index.html", "theme.css"]);
  assert.match(result.find((f) => f.path === "index.html").content, /<h1>Store<\/h1>\n<p>Welcome<\/p>/);
});

test("an edit that does not match exactly once, edits a missing file, or is cut off is refused whole", () => {
  assert.equal(applyBuildEdits('<<<EDIT path="app.js">>>\n<<<FIND>>>\nconst c = 9;\n<<<REPLACE>>>\nx\n<<<END EDIT>>>', base).error.code, "edit_mismatch");
  assert.equal(applyBuildEdits('<<<EDIT path="app.js">>>\n<<<FIND>>>\nconst\n<<<REPLACE>>>\nx\n<<<END EDIT>>>', base).error.code, "edit_mismatch", "ambiguous: twice");
  assert.equal(applyBuildEdits('<<<EDIT path="nope.js">>>\n<<<FIND>>>\na\n<<<REPLACE>>>\nb\n<<<END EDIT>>>', base).error.code, "edit_missing_file");
  assert.equal(applyBuildEdits('<<<DELETE path="nope.css">>>', base).error.code, "edit_missing_file");
  assert.equal(applyBuildEdits('<<<EDIT path="app.js">>>\n<<<FIND>>>\nconst b = 2;\n<<<REPLACE>>>\nconst', base).error.code, "unterminated_edit");
  assert.equal(applyBuildEdits("Just a question: which colour?", base).unchanged, true);
});

test("matching tolerates trailing spaces and Windows line endings, never a different text", () => {
  assert.equal(replaceOnce("a  \r\nb\n", "a\nb", "c"), "c\n");
  assert.equal(replaceOnce("abc", "abd", "x"), null);
  assert.equal(replaceOnce("$1 and $&", "$1", "$$"), "$$ and $&", "replacement text is literal");
});

test("stock photos resolve to openly licensed photos with credits; repeated subjects get different photos; misses become placeholders", async () => {
  const seen = [];
  setStockFetch(async (href, init) => {
    seen.push({ href, init });
    if (href.includes("q=unicorn")) return Response.json({ results: [] });
    return openverseStub(href);
  });
  try {
    const out = await resolveStockImages([
      { path: "index.html", content: '<img src="stock:blue jeans"><img src="stock:blue jeans"><div style="background:url(\'stock:denim\')"></div><img src="stock:unicorn">' },
      { path: "app.js", content: 'const img = "stock:denim";' },
      { path: CREDITS_PATH, content: "# Photo credits\n- Old <!-- openverse:99999999-aaaa-4bbb-8ccc-999999999999 -->" },
    ]);
    const page = out.files.find((f) => f.path === "index.html").content;
    const ids = [...page.matchAll(/images\/([0-9a-f-]{36})\/thumb\//g)].map((m) => m[1]);
    assert.equal(ids.length, 3);
    assert.notEqual(ids[0], ids[1], "two pictures of blue jeans are different photos");
    assert.match(page, /data:image\/svg\+xml,/, "the unicorn is a placeholder");
    assert.deepEqual(out.missing, ["unicorn"]);
    const credits = out.files.find((f) => f.path === CREDITS_PATH).content;
    assert.doesNotMatch(credits, /99999999/, "a photo no longer used loses its credit");
    assert.equal((credits.match(/<!-- openverse:/g) ?? []).length, new Set([...ids, ...[...out.files.find((f) => f.path === "app.js").content.matchAll(/images\/([0-9a-f-]{36})/g)].map((m) => m[1])]).size);
    assert.ok(seen.every(({ init }) => init.redirect === "error" && init.headers["User-Agent"] === "VibhavGPT-Build/1.0"));
    assert.match(missingPhotosNote(out.missing), /No openly licensed photo was found for unicorn/);
  } finally {
    setStockFetch(null);
  }
});

test("a specific subject with no match is broadened from the front, keeping its noun, before a placeholder is used", async () => {
  const asked = [];
  setStockFetch(async (href) => {
    const q = new URL(href).searchParams.get("q");
    if (q !== null) asked.push(q);
    return q === "slim jeans" ? openverseStub(href) : Response.json({ results: [] });
  });
  try {
    const out = await resolveStockImages([{ path: "index.html", content: '<img src="stock:dark indigo slim jeans">' }]);
    assert.deepEqual(asked, ["dark indigo slim jeans", "slim jeans"]);
    assert.match(out.files.find((f) => f.path === "index.html").content, /api\.openverse\.org\/v1\/images\//);
    assert.deepEqual(out.missing, []);
  } finally {
    setStockFetch(null);
  }
});

test("the photo search failing never fails the build: every photo becomes a placeholder", async () => {
  setStockFetch(async () => { throw new Error("offline"); });
  try {
    const out = await resolveStockImages([{ path: "index.html", content: '<img src="stock:a red scarf">' }]);
    assert.match(out.files[0].content, /^<img src="data:image\/svg\+xml,/);
    assert.equal(out.files.some((f) => f.path === CREDITS_PATH), false);
  } finally {
    setStockFetch(null);
  }
});

test("the preview inlines Openverse photos and the project's SVGs, and replaces other outside images; fonts are left alone", async () => {
  setStockFetch(async (href) => openverseStub(href));
  try {
    const id = "00000001-aaaa-4bbb-8ccc-000000000001";
    const html = `<img src="https://api.openverse.org/v1/images/${id}/thumb/"><img src="https://evil.example/x.jpg"><img src="logo.svg"><i style="background:url(https://cdn.example/b.png)"></i><style>@font-face{src:url(https://f.example/a.woff2)}</style><img src="stock:left over">`;
    const out = await inlinePreviewImages(html, [{ path: "logo.svg", content: "<svg xmlns='http://www.w3.org/2000/svg'></svg>" }]);
    assert.match(out, /<img src="data:image\/jpeg;base64,/);
    assert.doesNotMatch(out, /evil\.example|cdn\.example|api\.openverse\.org|stock:/);
    assert.match(out, /<img src="data:image\/svg\+xml,%3Csvg/);
    assert.match(out, /url\(https:\/\/f\.example\/a\.woff2\)/);
  } finally {
    setStockFetch(null);
  }
  assert.doesNotMatch(placeholderImage(`"><script>alert(1)</script>`), /[<>"]/, "a placeholder's label cannot break out of an attribute");
});

test("before saving: a web project must build into a preview, have working code when asked for interactions, and have real content", async () => {
  const page = (body) => `Made it.\n<<<PROJECT kind="web" entry="index.html">>>\n<<<FILE path="index.html">>>\n${body}\n<<<END FILE>>>`;
  assert.equal((await evaluateBuildReply(page("<h1>Hi</h1>"), { userText: "Make a page about cats" })).status, "files");
  assert.equal((await evaluateBuildReply(page("<h1>Shop</h1><button>Add to cart</button>"), { userText: "a store with a cart" })).code, "no_script");
  assert.equal((await evaluateBuildReply(page("<h1>Shop</h1><button>Add</button><script>let cart=[];</script>"), { userText: "a store with a cart" })).status, "files");
  assert.equal((await evaluateBuildReply(page("<p>Lorem ipsum dolor sit amet</p>"), { userText: "a bakery page" })).code, "placeholder_content");
  const broken = await evaluateBuildReply(page('<link rel="stylesheet" href="missing.css"><h1>Hi</h1>'), { userText: "a page" });
  assert.equal(broken.code, "preview_failed");
  assert.match(broken.problem, /missing\.css/);
  const cut = await evaluateBuildReply('Editing.\n<<<EDIT path="app.js">>>\n<<<FIND>>>\nconst', { base, cutOff: true });
  assert.equal(cut.code, "cut_off");
  assert.equal(cut.reply, "Editing.");
  assert.equal((await evaluateBuildReply('<<<EDIT path="a.js">>>\n<<<FIND>>>\na\n<<<REPLACE>>>\nb\n<<<END EDIT>>>', {})).code, "edit_missing_file", "an edit with no project");
  for (const code of ["edit_mismatch", "edit_missing_file", "unterminated_edit", "preview_failed", "no_script", "placeholder_content"]) assert.ok(BUILD_REPAIRABLE_CODES.has(code), code);
  assert.match(buildRepairInstruction("x", "edit_mismatch"), /copy each FIND text exactly/);
  assert.match(buildFailureReply("x", { previousRevision: 3, code: "edit_mismatch" }), /Version 3 of your project is unchanged\. You can try the change again/);
});

test("the chat follows new content only while the reader is at the end, and stops the moment they scroll up", () => {
  const at = (scrollTop, extra = {}) => ({ following: true, previousTop: scrollTop, scrollTop, scrollHeight: 2000, clientHeight: 800, ...extra });
  assert.equal(nextFollowing(at(1200)), true, "at the end");
  assert.equal(nextFollowing(at(1200 - FOLLOW_SLACK_PX)), true, "within the slack");
  assert.equal(nextFollowing(at(900, { previousTop: 1200 })), false, "scrolled up: stops following");
  assert.equal(nextFollowing(at(900, { following: false, previousTop: 900, scrollHeight: 2600 })), false, "content grew while reading: still not following");
  assert.equal(nextFollowing(at(600, { following: true, previousTop: 600, scrollHeight: 2600 })), true, "content grew while following (a big card): still following");
});
