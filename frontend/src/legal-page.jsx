// The Terms, Privacy and Guarantee views load on demand, in their own chunk, so the app bundle carries only what the app itself shows.
// A visit that starts on one of them (main.jsx) fetches the chunk before the first render: React then draws the view at once, where a lazy
// component would first show an empty fallback over the prerendered page and hold it for a moment.
import { lazy } from "react";

const load = () => import("./Legal.jsx");
const Lazy = lazy(load);
let loaded = null;

export const preloadLegal = () => load().then((module) => { loaded = module.default; });

export default function LegalPage(props) {
  const Page = loaded ?? Lazy;
  return <Page {...props} />;
}
