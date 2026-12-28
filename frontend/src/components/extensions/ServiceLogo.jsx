/**
 * A connector's logo. The services' own marks come from the bundled registry (logo-registry.js); a service with no
 * permitted mark shows a plain monogram, so nothing is passed off as a brand's artwork. VibhavGPT's own services keep
 * the icons drawn here.
 */

import { PLAIN_SERVICE_NAMES } from "./connector-directory.js";
import { PRODUCT_MARKS, logoUrl, monogram } from "./logo-registry.js";
import { resolveServiceLogoId } from "./service-logo-id.js";

function ProductMark({ id, size, className }) {
  // ── Weather (VibhavGPT's own) ────────────────────────────────────────────────────────────────
  if (id === "weather") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round"
        className={`service-logo service-logo--weather ${className}`}
        aria-label="Weather" role="img">
        <path d="M9 2.9v1.7M3.9 8h1.7M5.3 4.6l1.2 1.2M12.7 4.6l-1.2 1.2" stroke="#F59E0B" strokeWidth="1.7" />
        <circle cx="9" cy="8" r="3" stroke="#F59E0B" strokeWidth="1.7" />
        <path d="M8 19.5h8.4a3.9 3.9 0 0 0 .7-7.7A5.4 5.4 0 0 0 6.8 13.4 3.5 3.5 0 0 0 8 19.5Z" stroke="currentColor" strokeWidth="1.7" />
      </svg>
    );
  }

  // ── Web Search (VibhavGPT's own) ─────────────────────────────────────────────────────────────
  if (id === "web_search" || id === "web") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
        className={`service-logo service-logo--web ${className}`}
        aria-label="Web Search" role="img">
        <circle cx="12" cy="12" r="9.5" stroke="#3B82F6" strokeWidth="1.8" />
        <ellipse cx="12" cy="12" rx="4.5" ry="9.5" stroke="#3B82F6" strokeWidth="1.6" />
        <path d="M2.5 12h19" stroke="#3B82F6" strokeWidth="1.6" />
      </svg>
    );
  }

  return null;
}

export function ServiceLogo({ serviceId = "", size = 28, className = "", name }) {
  const id = resolveServiceLogoId(serviceId);
  const label = name || PLAIN_SERVICE_NAMES[id] || serviceId || "Connector";
  const box = { width: size, height: size };
  if (PRODUCT_MARKS.has(id)) return <ProductMark id={id} size={size} className={className} />;
  const url = logoUrl(id);
  if (url) {
    return (
      <span className={`service-logo service-logo--asset service-logo--${id} ${className}`.trim()} style={{ ...box, "--logo-pad": `${Math.round(size * 0.12)}px` }} role="img" aria-label={label}>
        <img src={url} alt="" width={size} height={size} decoding="async" draggable="false" />
      </span>
    );
  }
  return (
    <span className={`service-logo service-logo--monogram ${className}`.trim()} style={{ ...box, fontSize: Math.max(8, Math.round(size * 0.4)) }} role="img" aria-label={label} data-fallback="true">
      <span aria-hidden="true">{monogram(label)}</span>
    </span>
  );
}

export default ServiceLogo;
