// Each plan's mark: a small system that gains an orbit with every step up. Drawn here; decorative.
export function PlanMark({ level }) {
  const orbits = [0, 60, -60].slice(0, Math.min(level + 1, 3));
  return (
    <svg className="plan__mark" viewBox="0 0 56 56" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true" focusable="false">
      {orbits.map((angle) => (
        <g key={angle} transform={`rotate(${angle - 20} 28 28)`}>
          <ellipse cx="28" cy="28" rx="23" ry="9" />
          <circle className="plan__moon" cx="51" cy="28" r="3" />
        </g>
      ))}
      <circle cx="28" cy="28" r="6" />
      {level > 2 && <circle cx="28" cy="28" r="26.5" strokeDasharray="1.5 5" strokeLinecap="round" />}
    </svg>
  );
}
