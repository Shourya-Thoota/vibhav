// Where the API lives: the build's setting when one is given, else api.<this host> in production, else this origin in development
// (the Vite proxy forwards /api to the local API). The same rule as src/api.js and src/orbit-showcase-island.jsx.
export function apiBase(): string {
  const configured = import.meta.env.VITE_API_URL as string | undefined;
  if (configured) return configured.replace(/\/+$/, "");
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return "";
  return `https://api.${location.hostname.replace(/^www\./, "")}`;
}
