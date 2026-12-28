import { BrandLogo } from "./BrandLogo";

// Sign-in provider logos (2026-12-26): each provider's own logo file, so a button is recognised at a glance.
export const GitHubMark = () => (
  <>
    <BrandLogo file="github-black.svg" width={18} height={18} className="brand-logo--light" />
    <BrandLogo file="github-white.svg" width={18} height={18} className="brand-logo--dark" />
  </>
);

export const MicrosoftMark = () => <BrandLogo file="microsoft.svg" width={17} height={17} />;

export const DiscordMark = () => <BrandLogo file="discord.svg" width={20} height={15} />;

export const GoogleMark = () => <BrandLogo file="google-g.png" width={18} height={18} />;
