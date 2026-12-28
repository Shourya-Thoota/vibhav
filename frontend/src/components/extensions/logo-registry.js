/**
 * The one registry of connector marks. Every place that shows a connector's logo asks here, through ServiceLogo.
 *
 * The marks are the services' own artwork, downloaded once from their official sources, sanitized and bundled in
 * frontend/src/assets/logos (nothing is fetched from another site at run time). Where each came from, and the
 * entries that have no permitted mark and show a plain monogram instead, are listed in assets/logos/manifest.json
 * and explained in assets/logos/SOURCES.md.
 *
 * VibhavGPT's own services (weather, web search) keep the icons drawn in ServiceLogo.jsx.
 */

import { resolveServiceLogoId } from "./service-logo-id.js";

let files = {};
try {
  // Vite turns this into a map of file path to built URL. "no-inline" keeps each mark a file of its own, fetched only
  // where it is shown, instead of a data URL in the main bundle. Outside Vite (node tests) import.meta.glob does not
  // exist, and every logo is the monogram.
  files = import.meta.glob("../../assets/logos/*.{svg,png}", { eager: true, query: "?no-inline", import: "default" });
} catch {
  files = {};
}

const MARKS = Object.freeze(Object.fromEntries(Object.entries(files).map(([file, url]) => [file.replace(/^.*\//, "").replace(/\.(svg|png)$/, ""), url])));

/** VibhavGPT's own services: never a third-party mark. */
export const PRODUCT_MARKS = Object.freeze(new Set(["weather", "web_search"]));

/** The bundled mark for a service, or null when it has none (it then shows a monogram). */
export function logoUrl(serviceId) {
  const id = resolveServiceLogoId(serviceId);
  return Object.hasOwn(MARKS, id) ? MARKS[id] : null;
}

/** One or two letters for a service without a mark: "Google Workspace" is GW, "npm" is N. */
export function monogram(name = "") {
  const words = String(name).replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const letters = words.length > 1 ? words[0][0] + words[1][0] : words[0][0];
  return letters.toUpperCase();
}

export const bundledLogoIds = () => Object.keys(MARKS);
