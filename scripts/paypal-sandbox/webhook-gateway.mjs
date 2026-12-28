// The only thing the public tunnel can reach. It listens on 127.0.0.1:3002 and forwards exactly one request shape to the local API:
// POST /api/webhooks/paypal with a JSON body of at most 256 KB and PayPal's five signature headers. Every other method, path, query or
// body is answered here (404, 405, 413 or 415) and never reaches the API, so sign-in, checkout, account data and the rest of the API stay
// private to this machine. Nothing is logged except the time, the outcome and PayPal's transmission id (never a body or a header value
// that could carry a secret). Run with: node scripts/paypal-sandbox/webhook-gateway.mjs
import http from "node:http";

const LISTEN_PORT = Number(process.env.GATEWAY_PORT ?? 3002);
const API = new URL(process.env.GATEWAY_API ?? "http://127.0.0.1:3001");
if (!["127.0.0.1", "localhost"].includes(API.hostname)) throw new Error("The gateway forwards to the local API only.");
const PATH = "/api/webhooks/paypal";
const LIMIT = 256 * 1024;
const FORWARD = ["content-type", "paypal-auth-algo", "paypal-cert-url", "paypal-transmission-id", "paypal-transmission-sig", "paypal-transmission-time"];

const log = (outcome, req, extra = "") => console.log(`${new Date().toISOString()} ${outcome} ${req.method} ${req.url.length > 60 ? `${req.url.slice(0, 60)}…` : req.url}${extra}`);

const server = http.createServer((req, res) => {
  const refuse = (status, outcome) => { log(outcome, req); res.writeHead(status, { "content-type": "text/plain", connection: "close" }).end(); req.resume(); };
  if (req.url !== PATH) return refuse(404, "refused-path");
  if (req.method !== "POST") return refuse(405, "refused-method");
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return refuse(415, "refused-type");
  if (Number(req.headers["content-length"] ?? 0) > LIMIT) return refuse(413, "refused-size");
  const chunks = [];
  let size = 0;
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > LIMIT) { req.pause(); refuse(413, "refused-size"); req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (res.headersSent) return;
    const body = Buffer.concat(chunks);
    const headers = { "content-length": String(body.length) };
    for (const name of FORWARD) if (typeof req.headers[name] === "string") headers[name] = req.headers[name];
    const upstream = http.request({ host: API.hostname, port: API.port, path: PATH, method: "POST", headers, timeout: 30_000 }, (answer) => {
      answer.resume();
      const transmission = /^[A-Za-z0-9-]{1,64}$/.test(req.headers["paypal-transmission-id"] ?? "") ? ` transmission=${req.headers["paypal-transmission-id"]}` : "";
      log(`forwarded->${answer.statusCode}`, req, transmission);
      res.writeHead(answer.statusCode ?? 502, { "content-type": "text/plain" }).end();
    });
    upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
    upstream.on("error", () => { if (!res.headersSent) { log("upstream-unavailable", req); res.writeHead(503).end(); } });
    upstream.end(body);
  });
});
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.listen(LISTEN_PORT, "127.0.0.1", () => console.log(`Webhook gateway on 127.0.0.1:${LISTEN_PORT}: only POST ${PATH} reaches ${API.origin}.`));
