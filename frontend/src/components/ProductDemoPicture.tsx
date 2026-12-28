import { useId } from "react";

// The Image demo's picture (ProductDemo.tsx): a lighthouse on a sea cliff, drawn here as SVG so the preview needs no generated file and no
// API. A soft displacement and a paper grain give it a watercolour edge. Three looks (dusk, night, dawn); the frame crops it to the
// chosen shape.

const LOOKS = [
  { sky: ["#2d3f7c", "#b9779c", "#f4b27c"], sun: "#ffd9a3", sea: ["#3a5a92", "#1c315f"], glint: "#ffcf9a", cliff: ["#4a3a55", "#2a2234"], grass: "#4f6b5a", beam: 0.14, stars: 0 },
  { sky: ["#06122b", "#173263", "#3d5f95"], sun: "#eef2ff", sea: ["#12285a", "#081633"], glint: "#cfe0ff", cliff: ["#1b2236", "#0d1220"], grass: "#1f3137", beam: 0.36, stars: 1 },
  { sky: ["#8fbcf0", "#efcdc4", "#fbe6c3"], sun: "#fff3cf", sea: ["#78a6d8", "#4876ad"], glint: "#fff6dc", cliff: ["#7c6874", "#4f4250"], grass: "#7f9a74", beam: 0, stars: 0 },
] as const;

export function Lighthouse({ look, shape }: { look: number; shape: string }) {
  const id = useId().replace(/:/g, "");
  const c = LOOKS[look] ?? LOOKS[0];
  return (
    <svg viewBox="0 0 800 600" preserveAspectRatio="xMidYMid slice" role="img" aria-label={`A watercolour of a lighthouse on a sea cliff, ${["at dusk", "at night", "at dawn"][look] ?? ""}, ${shape.toLowerCase()}`}>
      <defs>
        <linearGradient id={`${id}sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={c.sky[0]} />
          <stop offset="0.55" stopColor={c.sky[1]} />
          <stop offset="1" stopColor={c.sky[2]} />
        </linearGradient>
        <linearGradient id={`${id}sea`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={c.sea[0]} />
          <stop offset="1" stopColor={c.sea[1]} />
        </linearGradient>
        <linearGradient id={`${id}cliff`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={c.cliff[0]} />
          <stop offset="1" stopColor={c.cliff[1]} />
        </linearGradient>
        <radialGradient id={`${id}sun`}>
          <stop offset="0" stopColor={c.sun} stopOpacity="1" />
          <stop offset="0.35" stopColor={c.sun} stopOpacity="0.55" />
          <stop offset="1" stopColor={c.sun} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}beam`} x1="1" y1="0" x2="0" y2="0">
          <stop offset="0" stopColor="#fff4c8" stopOpacity="0.9" />
          <stop offset="1" stopColor="#fff4c8" stopOpacity="0" />
        </linearGradient>
        <filter id={`${id}wash`} x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="3" seed="4" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="9" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        <filter id={`${id}paper`}>
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="9" />
          <feColorMatrix values="0 0 0 0 0.5  0 0 0 0 0.45  0 0 0 0 0.4  0 0 0 0.09 0" />
        </filter>
      </defs>
      <rect width="800" height="600" fill={`url(#${id}sky)`} />
      {c.stars ? [[90, 60], [180, 120], [260, 48], [340, 140], [420, 70], [520, 36], [150, 200], [60, 170], [470, 180], [300, 230]].map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" fill="#e8eeff" opacity="0.8" />) : null}
      <circle cx="250" cy={look === 1 ? 150 : 372} r="150" fill={`url(#${id}sun)`} />
      <circle cx="250" cy={look === 1 ? 150 : 372} r="34" fill={c.sun} opacity="0.95" />
      <g filter={`url(#${id}wash)`}>
        <path d="M-20 140 C 80 120, 160 150, 260 132 S 420 118, 520 140" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="18" fill="none" strokeLinecap="round" />
        <path d="M60 210 C 150 196, 230 214, 330 204" stroke="#ffffff" strokeOpacity="0.16" strokeWidth="12" fill="none" strokeLinecap="round" />
        <rect y="372" width="800" height="240" fill={`url(#${id}sea)`} />
        {[0, 1, 2, 3, 4, 5].map((n) => <path key={n} d={`M${150 + n * 6} ${392 + n * 26} h${200 - n * 22}`} stroke={c.glint} strokeOpacity={0.5 - n * 0.06} strokeWidth="5" strokeLinecap="round" />)}
        <path d="M-20 470 C 120 452, 260 488, 420 466 S 640 470, 820 456" stroke="#ffffff" strokeOpacity="0.12" strokeWidth="6" fill="none" />
        <path d="M470 600 L 470 430 C 500 400, 520 360, 560 350 L 640 330 C 700 320, 760 330, 820 322 L 820 600 Z" fill={`url(#${id}cliff)`} />
        <path d="M548 352 C 600 336, 650 326, 700 324 C 750 320, 790 326, 820 320 L 820 336 C 760 342, 690 338, 630 348 C 590 354, 566 360, 548 362 Z" fill={c.grass} />
        <path d="M470 600 C 486 560, 470 520, 494 470" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="8" fill="none" strokeLinecap="round" />
      </g>
      {c.beam > 0 && <path d="M636 222 L 150 150 L 150 300 Z" fill={`url(#${id}beam)`} opacity={c.beam} />}
      <g filter={`url(#${id}wash)`}>
        <path d="M620 336 L 628 230 L 646 230 L 654 336 Z" fill="#f1ece4" />
        <path d="M623 300 L 651 300 L 652 314 L 622 314 Z M626 262 L 648 262 L 649 276 L 625 276 Z" fill="#c4473d" />
        <rect x="624" y="212" width="26" height="20" rx="3" fill={look === 2 ? "#e9e2c9" : "#fff1b8"} />
        <path d="M620 212 L 637 194 L 654 212 Z" fill="#2c2f43" />
        <rect x="618" y="230" width="38" height="5" rx="2" fill="#2c2f43" />
        <path d="M664 336 L 664 316 L 690 316 L 690 336 Z" fill="#ece5da" />
        <path d="M660 318 L 677 304 L 694 318 Z" fill="#b2473f" />
      </g>
      {[[300, 250], [330, 236], [360, 256]].map(([x, y]) => <path key={x} d={`M${x} ${y} q 7 -6 14 0 q 7 -6 14 0`} stroke={look === 1 ? "#c9d6f2" : "#3b3346"} strokeWidth="2.2" fill="none" strokeLinecap="round" />)}
      <rect width="800" height="600" filter={`url(#${id}paper)`} />
    </svg>
  );
}
