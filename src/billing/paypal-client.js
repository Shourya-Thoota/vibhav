import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const apiOrigins = {
  sandbox: "https://api-m.sandbox.paypal.com",
  live: "https://api-m.paypal.com",
};

const webhookHeaders = {
  auth_algo: "paypal-auth-algo",
  cert_url: "paypal-cert-url",
  transmission_id: "paypal-transmission-id",
  transmission_sig: "paypal-transmission-sig",
  transmission_time: "paypal-transmission-time",
};

export class PayPalApiError extends Error {
  constructor(status, body) {
    super("PayPal could not complete the request.");
    this.status = status;
    this.issue = body?.details?.[0]?.issue;
    this.debugId = body?.debug_id;
  }
}

export function createPayPalClient({ environment, clientId, clientSecret, webhookId }, {
  fetchImpl = fetch,
  sleep = delay,
  now = Date.now,
} = {}) {
  const origin = apiOrigins[environment];
  if (!origin || !clientId || !clientSecret || !webhookId) throw new Error("PayPal billing is not configured.");
  let cachedToken;
  let tokenRequest;

  async function send(path, init) {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetchImpl(`${origin}${path}`, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      });
      const payload = await response.json().catch(() => null);
      if (response.ok) return payload;
      const error = new PayPalApiError(response.status, payload);
      if (response.status !== 429 || attempt === 2) throw error;
      const retryAfter = response.headers.get("retry-after");
      const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null;
      const wait = seconds === null && retryAfter ? Date.parse(retryAfter) - now() : seconds * 1000;
      const backoff = Math.max(Number.isFinite(wait) ? wait : 0, 250 * 2 ** attempt);
      if (backoff > 3_000) throw error;
      await sleep(backoff);
    }
  }

  async function accessToken() {
    if (cachedToken && now() < cachedToken.refreshAt) return cachedToken.value;
    tokenRequest ??= send("/v1/oauth2/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    }).then((payload) => {
      if (!payload?.access_token || !Number.isFinite(payload.expires_in) || payload.expires_in <= 0) {
        throw new Error("PayPal returned an invalid access token.");
      }
      cachedToken = { value: payload.access_token, refreshAt: now() + Math.max(0, payload.expires_in - 60) * 1000 };
      return cachedToken.value;
    }).finally(() => { tokenRequest = undefined; });
    return tokenRequest;
  }

  async function request(path, { method = "GET", body, requestId = randomUUID(), rawJson, representation = false } = {}) {
    const token = await accessToken();
    try {
      return await send(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(representation ? { Prefer: "return=representation" } : {}),
          ...(method === "POST" ? { "PayPal-Request-Id": requestId, "Content-Type": "application/json" } : {}),
        },
        body: rawJson ?? (body === undefined ? undefined : JSON.stringify(body)),
      });
    } catch (error) {
      if (error.status === 401 && cachedToken?.value === token) cachedToken = undefined;
      throw error;
    }
  }

  async function verifyWebhook(rawBody, headers) {
    if (!Buffer.isBuffer(rawBody)) return null;
    const envelope = { webhook_id: webhookId };
    for (const [field, header] of Object.entries(webhookHeaders)) {
      const value = headers[header];
      if (typeof value !== "string" || !value) return null;
      envelope[field] = value;
    }
    const rawEvent = rawBody.toString("utf8");
    let event;
    try { event = JSON.parse(rawEvent); } catch { return null; }
    if (typeof event?.id !== "string" || typeof event.event_type !== "string") return null;
    const rawJson = `${JSON.stringify(envelope).slice(0, -1)},"webhook_event":${rawEvent}}`;
    const result = await request("/v1/notifications/verify-webhook-signature", { method: "POST", rawJson });
    return result?.verification_status === "SUCCESS" ? event : null;
  }

  function approvalUrl(resource, relation = "approve") {
    const href = resource?.links?.find((link) => link.rel === relation)?.href;
    if (!href) throw new Error("PayPal did not return an approval page.");
    const url = new URL(href);
    const expected = environment === "live" ? "https://www.paypal.com" : "https://www.sandbox.paypal.com";
    if (url.origin !== expected || url.username || url.password) throw new Error("PayPal returned an invalid approval page.");
    return url.href;
  }

  return { request, verifyWebhook, approvalUrl };
}
