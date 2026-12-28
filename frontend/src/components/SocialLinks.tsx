import { socialLinksMarkup } from "../social-links.js";

// The one SocialLinks component: VibhavGPT's eight accounts with their marks (social-links.js). It renders the same markup the static pages
// carry (socialLinksMarkup), so every page shows exactly the same list; `display: contents` keeps the wrapper out of the layout, so the
// list sits in its container's grid as if it were written there.
export default function SocialLinks({ className }: { className?: string }) {
  return <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: socialLinksMarkup(className ? { className } : undefined) }} />;
}
