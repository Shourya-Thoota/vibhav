// The owner's "Jean Jeans" store, as synthetic Tecton replies (Batch 5 regression). No model is called and nothing is bought: the replies are
// fixed text, the photo search is a stub, and checkout is simulated in the page.

const file = (path, content) => `<<<FILE path="${path}">>>\n${content}\n<<<END FILE>>>`;

export const STORE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Jean Jeans</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header class="top">
    <a class="brand" href="#shop">Jean Jeans</a>
    <nav><a href="#shop">Shop</a><a href="#story">Our denim</a></nav>
  </header>
  <section class="hero">
    <div>
      <h1>Denim that fits the way you live</h1>
      <p>Raw, washed and stretch jeans cut in our own workshop.</p>
      <a class="button" href="#shop">Shop the collection</a>
    </div>
  </section>
  <main id="shop">
    <div class="filters" role="group" aria-label="Filter by fit">
      <button data-fit="all" class="active">All</button>
      <button data-fit="slim">Slim</button>
      <button data-fit="straight">Straight</button>
      <button data-fit="wide">Wide</button>
    </div>
    <div id="products" class="grid"></div>
  </main>
  <section id="story" class="story">
    <h2>Our denim</h2>
    <p>Every pair is made from 13 oz cotton denim and finished by hand.</p>
  </section>
  <script src="app.js"></script>
</body>
</html>`;

export const STORE_CSS = `:root { --ink: #14213d; --accent: #2b59c3; --paper: #f7f5f0; }
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, sans-serif; color: var(--ink); background: var(--paper); }
.top { display: flex; justify-content: space-between; align-items: center; padding: 16px 24px; background: #fff; position: sticky; top: 0; }
.top nav a { margin-left: 16px; color: var(--ink); text-decoration: none; }
.brand { font-weight: 800; font-size: 1.3rem; color: var(--accent); text-decoration: none; }
.hero { padding: 64px 24px; background: linear-gradient(120deg, #dfe7f7, #f7f5f0); }
.hero h1 { font-size: 2.4rem; margin: 0 0 12px; }
.button, button { background: var(--accent); color: #fff; border: 0; border-radius: 8px; padding: 10px 16px; cursor: pointer; text-decoration: none; }
.filters { display: flex; gap: 8px; padding: 24px; flex-wrap: wrap; }
.filters button { background: #fff; color: var(--ink); border: 1px solid #ccd; }
.filters button.active { background: var(--ink); color: #fff; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 20px; padding: 0 24px 32px; }
.card { background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 10px rgba(20,33,61,.08); }
.card img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; display: block; background: #e5e9f2; }
.card .body { padding: 12px 16px 16px; }
.story { padding: 32px 24px 64px; }
@media (max-width: 600px) { .hero h1 { font-size: 1.8rem; } .top nav { display: none; } }`;

export const STORE_JS = `const products = [
  { id: "indigo-slim", name: "Indigo Slim", fit: "slim", image: "stock:dark indigo slim jeans" },
  { id: "stonewash-straight", name: "Stonewash Straight", fit: "straight", image: "stock:light stonewash jeans" },
  { id: "black-wide", name: "Black Wide Leg", fit: "wide", image: "stock:black wide leg jeans" },
  { id: "raw-straight", name: "Raw Selvedge", fit: "straight", image: "stock:raw selvedge denim" },
];
let fit = "all";

function render() {
  const grid = document.getElementById("products");
  grid.innerHTML = products.filter((p) => fit === "all" || p.fit === fit).map((p) => \`
    <article class="card" data-id="\${p.id}">
      <img src="\${p.image}" alt="\${p.name} jeans">
      <div class="body"><h3>\${p.name}</h3><p>\${p.fit} fit</p></div>
    </article>\`).join("");
}

document.querySelectorAll(".filters button").forEach((button) => button.addEventListener("click", () => {
  fit = button.dataset.fit;
  document.querySelectorAll(".filters button").forEach((b) => b.classList.toggle("active", b === button));
  render();
}));
render();`;

export const firstBuildReply = [
  "Jean Jeans is a denim store with a hero, fit filters and a product grid with photos.",
  '<<<PROJECT kind="web" entry="index.html">>>',
  file("index.html", STORE_HTML),
  file("styles.css", STORE_CSS),
  file("app.js", STORE_JS),
].join("\n");

export const FOLLOW_UP = "Use real stock photos for the hero and products, add product prices, and add a functional shopping cart.";

// The follow-up, as targeted edits: prices and a cart in app.js, a cart button and panel in the page, a hero photo, and styles appended.
export const followUpReply = `Added a hero photo, prices on every product and a working cart with quantities and a total.
<<<EDIT path="index.html">>>
<<<FIND>>>
    <nav><a href="#shop">Shop</a><a href="#story">Our denim</a></nav>
<<<REPLACE>>>
    <nav><a href="#shop">Shop</a><a href="#story">Our denim</a><button id="cart-toggle" aria-controls="cart">Cart (<span id="cart-count">0</span>)</button></nav>
<<<FIND>>>
      <a class="button" href="#shop">Shop the collection</a>
    </div>
<<<REPLACE>>>
      <a class="button" href="#shop">Shop the collection</a>
    </div>
    <img class="hero-photo" src="stock:model wearing blue jeans" alt="A person wearing Jean Jeans denim">
<<<FIND>>>
  <script src="app.js"></script>
<<<REPLACE>>>
  <aside id="cart" class="cart" hidden aria-label="Shopping cart">
    <h2>Your cart</h2>
    <ul id="cart-items"></ul>
    <p class="total">Total: <strong id="cart-total">$0.00</strong></p>
    <button id="checkout">Checkout</button>
    <p id="checkout-note" role="status"></p>
  </aside>
  <script src="app.js"></script>
<<<END EDIT>>>
<<<EDIT path="app.js">>>
<<<FIND>>>
let fit = "all";
<<<REPLACE>>>
const prices = { "indigo-slim": 79, "stonewash-straight": 69, "black-wide": 85, "raw-straight": 120 };
products.forEach((p) => { p.price = prices[p.id]; });
let fit = "all";
const cart = new Map();
const money = (n) => "$" + n.toFixed(2);

function renderCart() {
  const lines = [...cart.entries()].map(([id, qty]) => ({ product: products.find((p) => p.id === id), qty }));
  document.getElementById("cart-count").textContent = String(lines.reduce((n, line) => n + line.qty, 0));
  document.getElementById("cart-total").textContent = money(lines.reduce((sum, line) => sum + line.qty * line.product.price, 0));
  document.getElementById("cart-items").innerHTML = lines.map(({ product, qty }) => \`
    <li data-id="\${product.id}">\${product.name} × <span class="qty">\${qty}</span> — \${money(product.price * qty)}
      <button class="less" aria-label="One fewer \${product.name}">−</button>
      <button class="more" aria-label="One more \${product.name}">+</button>
      <button class="remove" aria-label="Remove \${product.name}">Remove</button></li>\`).join("") || "<li>Your cart is empty.</li>";
}
function change(id, by) {
  const next = (cart.get(id) ?? 0) + by;
  if (next > 0) cart.set(id, next); else cart.delete(id);
  renderCart();
}
<<<FIND>>>
      <div class="body"><h3>\${p.name}</h3><p>\${p.fit} fit</p></div>
<<<REPLACE>>>
      <div class="body"><h3>\${p.name}</h3><p>\${p.fit} fit · <strong class="price">\${money(p.price)}</strong></p>
        <button class="add" data-id="\${p.id}">Add to cart</button></div>
<<<FIND>>>
  render();
}));
render();
<<<REPLACE>>>
  render();
}));
document.getElementById("products").addEventListener("click", (event) => {
  const button = event.target.closest(".add");
  if (button) change(button.dataset.id, 1);
});
document.getElementById("cart-items").addEventListener("click", (event) => {
  const id = event.target.closest("li")?.dataset.id;
  if (!id) return;
  if (event.target.matches(".more")) change(id, 1);
  if (event.target.matches(".less")) change(id, -1);
  if (event.target.matches(".remove")) { cart.delete(id); renderCart(); }
});
document.getElementById("cart-toggle").addEventListener("click", () => { const panel = document.getElementById("cart"); panel.hidden = !panel.hidden; });
document.getElementById("checkout").addEventListener("click", () => {
  document.getElementById("checkout-note").textContent = cart.size ? "This is a demo store: no payment was taken." : "Add something to your cart first.";
});
render();
renderCart();
<<<END EDIT>>>
<<<EDIT path="styles.css">>>
<<<FIND>>>
.story { padding: 32px 24px 64px; }
<<<REPLACE>>>
.story { padding: 32px 24px 64px; }
.hero { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; align-items: center; }
.hero-photo { width: 100%; border-radius: 16px; aspect-ratio: 4 / 3; object-fit: cover; }
.price { color: var(--accent); }
.cart { position: fixed; right: 16px; top: 72px; width: min(360px, 92vw); background: #fff; border-radius: 12px; padding: 16px; box-shadow: 0 8px 30px rgba(20,33,61,.2); }
.cart ul { list-style: none; padding: 0; }
.cart li { padding: 6px 0; border-bottom: 1px solid #eee; }
@media (max-width: 600px) { .hero { grid-template-columns: 1fr; } }
<<<END EDIT>>>`;

// A later edit that does not match the files (the FIND text is not in app.js): the change cannot be applied, and nothing is saved.
export const mismatchedReply = `Changed the currency to euros.
<<<EDIT path="app.js">>>
<<<FIND>>>
const money = (n) => "£" + n.toFixed(2);
<<<REPLACE>>>
const money = (n) => "€" + n.toFixed(2);
<<<END EDIT>>>`;

// Openverse, stubbed: every search finds openly licensed photos with fixed ids; every thumbnail is a tiny JPEG.
export const PHOTO_IDS = Array.from({ length: 8 }, (_, i) => `0000000${i}-aaaa-4bbb-8ccc-${String(i).padStart(12, "d")}`);
export const TINY_JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
export function openverseStub(href) {
  const url = new URL(href);
  if (url.host !== "api.openverse.org") return null;
  if (/\/thumb\/?$/.test(url.pathname)) return new Response(TINY_JPEG, { headers: { "Content-Type": "image/jpeg" } });
  const q = url.searchParams.get("q") ?? "";
  const results = PHOTO_IDS.map((id, i) => ({ id, title: `${q} ${i + 1}`, creator: "Fixture Photographer", license: "by", license_version: "4.0", foreign_landing_url: `https://example.org/photo/${i}` }));
  return Response.json({ results });
}

// A small solid-colour PNG per photo, so a preview's photos are visibly different in screenshots (still synthetic: no real photo is fetched).
import { deflateSync } from "node:zlib";
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
export function swatchPng(index, width = 120, height = 90) {
  const hues = [[34, 58, 110], [92, 130, 190], [30, 30, 38], [60, 80, 120], [140, 160, 200], [50, 70, 90], [20, 40, 80], [110, 120, 140]];
  const [r, g, b] = hues[index % hues.length];
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) { const shade = 0.75 + 0.35 * ((x + y) / (width + height)); row[1 + x * 3] = Math.min(255, r * shade); row[2 + x * 3] = Math.min(255, g * shade); row[3 + x * 3] = Math.min(255, b * shade); }
    rows.push(row);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
export function openverseSwatchStub(href) {
  const url = new URL(href);
  if (url.host === "api.openverse.org" && /\/thumb\/?$/.test(url.pathname)) {
    const index = PHOTO_IDS.findIndex((id) => url.pathname.includes(id));
    return new Response(swatchPng(Math.max(0, index)), { headers: { "Content-Type": "image/png" } });
  }
  return openverseStub(href);
}
