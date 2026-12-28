// VibhavGPT's loading pieces (Batch 3B #32). One small mark, a ring with an accent arc that turns, replaces the bouncing dots and the
// morphing orb. Skeletons stand in for content whose shape is known (a conversation, a list, usage meters) so the page doesn't jump when it
// arrives. None of these claim progress: they say only that something is loading. Under reduced motion the arc stops and the skeleton
// shimmer is off (styles.css, "Loading").

/** The branded activity mark, with an optional visible label. */
export function LoadingLine({ label, className = "" }) {
  return (
    <span className={`vg-loading ${className}`.trim()} role="status" aria-live="polite">
      <span className="vg-loader" aria-hidden="true" />
      {label ? <span className="vg-loading__label">{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  );
}

/** A grey block shaped like the content it stands in for. */
export function Skeleton({ width, height = 12, radius, className = "" }) {
  return <span className={`vg-skeleton ${className}`.trim()} aria-hidden="true" style={{ width, height, borderRadius: radius }} />;
}

/** A conversation loading: alternating message shapes. */
export function ConversationSkeleton({ label = "Loading conversation" }) {
  return (
    <div className="vg-skeleton-thread" aria-busy="true">
      <LoadingLine label={label} className="vg-loading--quiet" />
      <div className="vg-skeleton-thread__user"><Skeleton width="42%" height={38} radius={16} /></div>
      <div className="vg-skeleton-thread__reply">
        <Skeleton width="92%" /><Skeleton width="86%" /><Skeleton width="64%" />
      </div>
      <div className="vg-skeleton-thread__user"><Skeleton width="30%" height={38} radius={16} /></div>
      <div className="vg-skeleton-thread__reply">
        <Skeleton width="88%" /><Skeleton width="72%" />
      </div>
    </div>
  );
}

/** A list loading: a few rows of two lines each. */
export function ListSkeleton({ label, rows = 3 }) {
  return (
    <div className="vg-skeleton-list" aria-busy="true">
      <LoadingLine label={label} className="vg-loading--quiet" />
      {Array.from({ length: rows }, (_, index) => (
        <div className="vg-skeleton-list__row" key={index}>
          <Skeleton width={`${58 - index * 9}%`} height={13} />
          <Skeleton width={`${82 - index * 6}%`} height={10} />
        </div>
      ))}
    </div>
  );
}

/** Usage meters loading: label and bar pairs. */
export function MeterSkeleton({ label, rows = 3 }) {
  return (
    <div className="vg-skeleton-list" aria-busy="true">
      <LoadingLine label={label} className="vg-loading--quiet" />
      {Array.from({ length: rows }, (_, index) => (
        <div className="vg-skeleton-list__row" key={index}>
          <Skeleton width="34%" height={12} />
          <Skeleton width="100%" height={8} radius={999} />
        </div>
      ))}
    </div>
  );
}
