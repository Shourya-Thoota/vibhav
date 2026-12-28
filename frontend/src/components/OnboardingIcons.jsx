// The onboarding survey's use-case tiles (2026-11-20): one small, original, colourful mark per answer, drawn inline (no image request, no
// icon font). Each is a 32-unit square in two or three fixed colours, legible on the light and the dark sky alike. `--tile-hue` is the
// tile's tint when selected.
const ICONS = {
  study: { hue: "#2563eb", svg: (
    <>
      <path d="M16 6 3 12.5 16 19l13-6.5L16 6Z" fill="#2563eb" />
      <path d="M8.5 15.6V21c0 1.9 3.4 3.6 7.5 3.6s7.5-1.7 7.5-3.6v-5.4L16 19.4l-7.5-3.8Z" fill="#93c5fd" />
      <path d="M27 13.2v6.3" stroke="#1e3a8a" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="27" cy="21" r="1.7" fill="#f59e0b" />
    </>
  ) },
  code: { hue: "#7c3aed", svg: (
    <>
      <rect x="3" y="6" width="26" height="20" rx="4" fill="#ede9fe" />
      <rect x="3" y="6" width="26" height="5" rx="2.5" fill="#7c3aed" />
      <path d="m12 15-3.5 3.5L12 22M20 15l3.5 3.5L20 22" stroke="#5b21b6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="m17.2 14.2-2.4 8.6" stroke="#a78bfa" strokeWidth="2" strokeLinecap="round" />
    </>
  ) },
  "build-3d": { hue: "#ea580c", svg: (
    <>
      <path d="M16 4 27 10v12l-11 6-11-6V10l11-6Z" fill="#fdba74" />
      <path d="M16 16 27 10v12l-11 6V16Z" fill="#ea580c" />
      <path d="M16 16 5 10v12l11 6V16Z" fill="#f97316" />
      <path d="M16 4 27 10l-11 6L5 10l11-6Z" fill="#fed7aa" />
    </>
  ) },
  write: { hue: "#db2777", svg: (
    <>
      <path d="M21.5 4.5 27.5 10.5 13 25l-7.5 1.5L7 19 21.5 4.5Z" fill="#f9a8d4" />
      <path d="M21.5 4.5 27.5 10.5l-3 3-6-6 3-3Z" fill="#db2777" />
      <path d="M7 19 13 25l-7.5 1.5L7 19Z" fill="#831843" />
      <path d="M4 29h14" stroke="#db2777" strokeWidth="2" strokeLinecap="round" />
    </>
  ) },
  research: { hue: "#0d9488", svg: (
    <>
      <circle cx="13.5" cy="13.5" r="8.5" fill="#ccfbf1" stroke="#0d9488" strokeWidth="2.6" />
      <path d="m20 20 7 7" stroke="#115e59" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M9.5 12.5a4.5 4.5 0 0 1 4-3.9" stroke="#14b8a6" strokeWidth="2" strokeLinecap="round" fill="none" />
    </>
  ) },
  images: { hue: "#16a34a", svg: (
    <>
      <rect x="3.5" y="5.5" width="25" height="21" rx="4" fill="#dcfce7" />
      <circle cx="22" cy="11.5" r="3" fill="#facc15" />
      <path d="M3.5 22.5 11 14l6.5 7 3.5-3.5 7.5 7.5v.5a4 4 0 0 1-4 4h-17a4 4 0 0 1-4-4v-3Z" fill="#16a34a" />
      <path d="M17.5 21 21 17.5l7.5 7.5" fill="#15803d" />
    </>
  ) },
  email: { hue: "#dc2626", svg: (
    <>
      <rect x="2.5" y="8" width="20" height="15" rx="3" fill="#fecaca" />
      <path d="m3.5 9.5 9 6.5 9-6.5" stroke="#dc2626" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <rect x="17" y="15" width="12.5" height="12" rx="2.5" fill="#fff" stroke="#b91c1c" strokeWidth="1.6" />
      <path d="M17 18.5h12.5" stroke="#dc2626" strokeWidth="2" />
      <circle cx="21.5" cy="22.5" r="1.2" fill="#b91c1c" /><circle cx="25" cy="22.5" r="1.2" fill="#fca5a5" />
    </>
  ) },
  docs: { hue: "#0891b2", svg: (
    <>
      <path d="M6 3.5h12l7 7V27a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2Z" fill="#cffafe" />
      <path d="M18 3.5v7h7" fill="#67e8f9" />
      <rect x="8" y="15" width="13" height="9.5" rx="1.2" fill="#fff" stroke="#0e7490" strokeWidth="1.4" />
      <path d="M8 18.2h13M8 21.4h13M12.4 15v9.5M16.8 15v9.5" stroke="#0891b2" strokeWidth="1.2" />
      <path d="M8 9.5h6" stroke="#0e7490" strokeWidth="1.8" strokeLinecap="round" />
    </>
  ) },
  business: { hue: "#d97706", svg: (
    <>
      <path d="M17.5 3.5c5 1.5 8 6 7.5 12.5l-6.5 6.5-8-8L17 8c.2-1.7.4-3.2.5-4.5Z" fill="#fbbf24" />
      <circle cx="19.5" cy="12.5" r="2.6" fill="#fff" stroke="#b45309" strokeWidth="1.4" />
      <path d="m10.5 14.5-5 1 3.5-5.5 5 .5-3.5 4ZM17.5 21.5l-1 5 5.5-3.5-.5-5-4 3.5Z" fill="#d97706" />
      <path d="M8.5 20.5c-2 .5-3.2 2.4-3.5 6 3.6-.3 5.5-1.5 6-3.5" fill="#f97316" />
    </>
  ) },
  chat: { hue: "#0284c7", svg: (
    <>
      <path d="M5 5.5h15a3 3 0 0 1 3 3V16a3 3 0 0 1-3 3h-8l-5.5 4.5V19H5a3 3 0 0 1-3-3V8.5a3 3 0 0 1 3-3Z" fill="#0284c7" />
      <path d="M26 11.5h1a3 3 0 0 1 3 3V21a3 3 0 0 1-3 3h-1v4l-5-4h-6a3 3 0 0 1-3-3v-.5" fill="#7dd3fc" />
      <circle cx="8" cy="12.3" r="1.5" fill="#fff" /><circle cx="12.5" cy="12.3" r="1.5" fill="#fff" /><circle cx="17" cy="12.3" r="1.5" fill="#fff" />
    </>
  ) },
};

export function tileHue(value) {
  return ICONS[value]?.hue ?? "var(--color-accent)";
}

export function OnboardingIcon({ value }) {
  const icon = ICONS[value];
  if (!icon) return null;
  return (
    <svg className="survey-tile__svg" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" focusable="false">
      {icon.svg}
    </svg>
  );
}
