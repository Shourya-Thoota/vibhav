import { BrandLogo } from "../../src/components/BrandLogo";

// The marks on the download button. Android shows its robot (credited in the footer); Mac and Windows share a plain laptop, not a logo.
export const AndroidMark = () => <BrandLogo file="android-head.svg" width={24} height={14} />;

export const LaptopMark = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M5 6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10H5z" />
    <path d="M2.5 20h19" />
  </svg>
);
