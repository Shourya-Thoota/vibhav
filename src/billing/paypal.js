import { config } from "../config.js";
import { createPayPalClient, PayPalApiError } from "./paypal-client.js";

export class PayPalCheckoutError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

let client;

export function getPayPalClient() {
  const { environment, clientId, clientSecret, webhookId } = config.paypal;
  if (!["sandbox", "live"].includes(environment) || !clientId || !clientSecret || !webhookId) return null;
  client ??= createPayPalClient(config.paypal);
  return client;
}

export function paypalCheckoutEnabled() {
  return config.paypal.checkoutEnabled && Boolean(getPayPalClient());
}

export function requirePayPalCheckout() {
  if (!paypalCheckoutEnabled()) throw new PayPalCheckoutError("PayPal checkout is currently unavailable.", 503);
  return getPayPalClient();
}

export function billingOrigin(origin) {
  return config.clientOrigins.includes(origin) ? origin : config.clientOrigins[0];
}

export function logPayPalFailure(event, error) {
  const debugId = /^[a-z0-9-]{1,64}$/i.test(error.debugId ?? "") ? error.debugId : undefined;
  console.warn(JSON.stringify({ event, paypalStatus: error instanceof PayPalApiError ? error.status : undefined, debugId }));
}
