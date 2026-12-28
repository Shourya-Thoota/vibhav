import { useEffect, useId, useMemo, useRef, useState } from "react";
import { normalizeBuddy, needsEyeOutline, shadeHex } from "./buddy-model.js";
import { buddyGeometry } from "./buddy-shapes.js";
import "./buddy.css";

// The buddy itself: one inline SVG drawn from the saved record (shape + colour), a soft clay body with two white capsule eyes. No image
// request, no library, no canvas. It is the same drawing everywhere: the welcome survey, Settings' preview, and the homepages.
//
// `alive` adds the small behaviours, all of them off under prefers-reduced-motion (the CSS stops the transitions too):
// - it blinks every four to six seconds, and not while the tab is hidden;
// - with a mouse or trackpad, its eyes look toward the pointer (2.5 units at most) and back to centre when the pointer leaves;
// - its eyes look down while the composer has focus (on the home surface);
// - it tilts up a little on hover, and gives a small bounce when pressed.
// The eyes move through two CSS variables written at most once per animation frame, so a moving pointer never re-renders React.
//
// It is decoration unless given an `onPress`: then it is a button named by `label`. It never takes layout space beyond its fixed size.
//
// Phase 2 adds depth and moods:
// - the clay has a soft contact shadow on the ground, a darker underside, a highlight where the light lands and a fine grain;
// - `mood` (BUDDY_MOODS) sets a look and, with motion allowed, a short animation: happy (closed happy eyes, cheeks, a smile, a hop),
//   thinking (eyes up, a slow sway), talking (the mouth moves), sleepy (eyes half closed), giggle (a wiggle) and wave (a greeting hop);
// - `alive` figures also breathe and float gently, and react to play: resting a mouse on one for a moment makes it happy, and three
//   quick presses make it giggle; after a minute with no input anywhere on the page it gets sleepy until something happens.
// Under reduced motion nothing moves and nothing changes on its own: only the `mood` given is shown, as a still look.
const REACH = 2.5;
const PET_MS = 900;
const GIGGLE_PRESSES = 3;
const GIGGLE_WINDOW_MS = 1200;
const SLEEPY_AFTER_MS = 60_000;

// Still when the device asks for reduced motion or the app's own "Reduce motion" setting is on (data-motion="reduce" on <html>).
export const motionReduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches
  || document.documentElement.getAttribute("data-motion") === "reduce";

export default function BuddyFigure({ buddy, size = 64, alive = false, mood = "idle", label = "", onPress, className = "", ...rest }) {
  const record = normalizeBuddy(buddy);
  const ref = useRef(null);
  const id = useId().replace(/:/g, "");
  const geometry = buddyGeometry(record.shape);
  const palette = useMemo(() => ({
    light: shadeHex(record.color, 0.2),
    base: record.color,
    dark: shadeHex(record.color, -0.24),
    rim: shadeHex(record.color, -0.15),
    socket: shadeHex(record.color, -0.45),
    glow: `${shadeHex(record.color, -0.5)}55`,
    outline: needsEyeOutline(record.color) ? shadeHex(record.color, -0.5) : null,
    under: shadeHex(record.color, -0.55),
    mouth: shadeHex(record.color, -0.62),
  }), [record.color]);
  // A mood the figure gives itself through play (petting, giggles) or idleness (sleepy). Never set under reduced motion.
  const [played, setPlayed] = useState(null);
  const [sleepy, setSleepy] = useState(false);
  const presses = useRef([]);
  const playTimer = useRef(0);
  const play = (next, ms) => {
    window.clearTimeout(playTimer.current);
    setPlayed(next);
    if (ms) playTimer.current = window.setTimeout(() => setPlayed(null), ms);
  };
  useEffect(() => () => window.clearTimeout(playTimer.current), []);
  const shownMood = played ?? (mood && mood !== "idle" ? mood : sleepy ? "sleepy" : "idle");

  useEffect(() => {
    const element = ref.current;
    if (!alive || !element) return undefined;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
    let frame = 0;
    let blinkTimer = 0;
    let openTimer = 0;
    let look = { x: 0, y: 0 };
    let composing = false;

    const apply = () => {
      frame = 0;
      const still = motionReduced();
      const x = still || composing ? 0 : look.x;
      const y = still ? 0 : composing ? REACH : look.y;
      element.style.setProperty("--buddy-look-x", x.toFixed(2));
      element.style.setProperty("--buddy-look-y", y.toFixed(2));
      element.toggleAttribute("data-composing", composing && !still);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };

    const onPointerMove = (event) => {
      if (motionReduced() || !finePointer.matches || event.pointerType === "touch") return;
      const box = element.getBoundingClientRect();
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height / 2);
      const distance = Math.hypot(dx, dy) || 1;
      const strength = Math.min(1, distance / 240);
      look = { x: (dx / distance) * REACH * strength, y: (dy / distance) * REACH * strength };
      schedule();
    };
    const onPointerLeave = () => { look = { x: 0, y: 0 }; schedule(); };
    const inComposer = (target) => target instanceof Element && Boolean(target.closest(".composer"));
    const onFocusIn = (event) => { if (inComposer(event.target)) { composing = true; schedule(); } };
    const onFocusOut = (event) => { if (inComposer(event.target) && !inComposer(event.relatedTarget)) { composing = false; schedule(); } };

    const blink = () => {
      if (!motionReduced() && !document.hidden) {
        element.setAttribute("data-blink", "");
        openTimer = window.setTimeout(() => element.removeAttribute("data-blink"), 140);
      }
      blinkTimer = window.setTimeout(blink, 4000 + Math.random() * 2000);
    };
    blinkTimer = window.setTimeout(blink, 2500 + Math.random() * 2000);

    // Sleepy after a minute with no input anywhere; any input wakes it.
    let sleepTimer = 0;
    const wake = () => {
      window.clearTimeout(sleepTimer);
      setSleepy(false);
      sleepTimer = window.setTimeout(() => { if (!motionReduced() && !document.hidden) setSleepy(true); }, SLEEPY_AFTER_MS);
    };
    wake();
    const wakeEvents = ["pointerdown", "keydown", "wheel", "touchstart"];
    wakeEvents.forEach((type) => window.addEventListener(type, wake, { passive: true, capture: true }));
    let lastMove = 0;
    const onMoveWake = () => { const now = Date.now(); if (now - lastMove > 1000) { lastMove = now; wake(); } };
    window.addEventListener("pointermove", onMoveWake, { passive: true });

    // Petting: a mouse resting on the figure for a moment makes it happy until the pointer leaves.
    let petTimer = 0;
    const onEnter = (event) => {
      if (motionReduced() || event.pointerType === "touch" || !finePointer.matches) return;
      petTimer = window.setTimeout(() => setPlayed((current) => current ?? "happy"), PET_MS);
    };
    const onLeave = () => { window.clearTimeout(petTimer); setPlayed((current) => (current === "happy" ? null : current)); };
    element.addEventListener("pointerenter", onEnter);
    element.addEventListener("pointerleave", onLeave);

    composing = inComposer(document.activeElement);
    schedule();
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onPointerLeave);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    calm.addEventListener?.("change", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(blinkTimer);
      window.clearTimeout(openTimer);
      window.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onPointerLeave);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      calm.removeEventListener?.("change", schedule);
      window.clearTimeout(sleepTimer);
      window.clearTimeout(petTimer);
      wakeEvents.forEach((type) => window.removeEventListener(type, wake, { capture: true }));
      window.removeEventListener("pointermove", onMoveWake);
      element.removeEventListener("pointerenter", onEnter);
      element.removeEventListener("pointerleave", onLeave);
    };
  }, [alive]);

  const press = () => {
    const element = ref.current;
    if (element && !motionReduced()) {
      element.removeAttribute("data-pop");
      // Restart the bounce if it is pressed again mid-way.
      void element.getBoundingClientRect();
      element.setAttribute("data-pop", "");
      window.setTimeout(() => element.removeAttribute("data-pop"), 560);
      // Three quick presses: a giggle.
      const now = Date.now();
      presses.current = [...presses.current.filter((at) => now - at < GIGGLE_WINDOW_MS), now];
      if (presses.current.length >= GIGGLE_PRESSES) { presses.current = []; play("giggle", 1100); }
    }
    onPress?.();
  };

  const { eyes } = geometry;
  const eye = (dx) => (
    <g transform={`translate(${eyes.x + dx} ${eyes.y}) rotate(${eyes.tilt})`}>
      <rect className="buddy__socket" x={-eyes.width / 2} y={-eyes.height / 2 + 1.2} width={eyes.width} height={eyes.height} rx={eyes.width / 2} fill={palette.socket} />
      <rect
        className="buddy__eye"
        x={-eyes.width / 2}
        y={-eyes.height / 2}
        width={eyes.width}
        height={eyes.height}
        rx={eyes.width / 2}
        fill={`url(#${id}-eye)`}
        {...(palette.outline ? { stroke: palette.outline, strokeWidth: 0.8 } : {})}
      />
      {/* Closed, smiling eyes for happy moods: an upturned arc in place of the capsule. */}
      <path className="buddy__happy-eye" d={`M${-eyes.width * 0.75} ${eyes.height * 0.12}Q0 ${-eyes.height * 0.42} ${eyes.width * 0.75} ${eyes.height * 0.12}`} fill="none" stroke="#ffffff" strokeWidth={eyes.width * 0.42} strokeLinecap="round" />
    </g>
  );
  const face = {
    mouthY: eyes.y + eyes.height / 2 + 6.5,
    cheekY: eyes.y + eyes.height / 2 + 1.5,
    cheekDx: eyes.gap / 2 + eyes.width + 1.5,
  };

  const drawing = (
    <svg className="buddy__svg" viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" focusable="false" style={{ "--buddy-glow": palette.glow }}>
      <defs>
        <radialGradient id={`${id}-body`} cx="36%" cy="30%" r="78%">
          <stop offset="0" stopColor={palette.light} />
          <stop offset="0.55" stopColor={palette.base} />
          <stop offset="1" stopColor={palette.dark} />
        </radialGradient>
        {/* The underside: the clay turns away from the light toward the bottom right. */}
        <radialGradient id={`${id}-under`} cx="72%" cy="88%" r="62%">
          <stop offset="0" stopColor={palette.under} stopOpacity="0.55" />
          <stop offset="1" stopColor={palette.under} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-shine`} cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.75" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-ground`} cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#000000" stopOpacity="0.28" />
          <stop offset="1" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}-eye`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#e6eaf0" />
        </linearGradient>
        {/* A fine, fixed grain, kept inside the body: hand-pressed clay rather than plastic. */}
        <filter id={`${id}-grain`} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2" seed="7" result="noise" />
          <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.2 1.25" result="speckle" />
          <feComposite in="speckle" in2="SourceAlpha" operator="in" />
        </filter>
      </defs>
      <ellipse className="buddy__ground" cx="50" cy="93" rx="31" ry="5" fill={`url(#${id}-ground)`} />
      <g className="buddy__float">
        <g className="buddy__figure">
          <g className="buddy__breath">
            <path className="buddy__body" d={geometry.path} fill={`url(#${id}-body)`} />
            <path className="buddy__under" d={geometry.path} fill={`url(#${id}-under)`} />
            <path className="buddy__grain" d={geometry.path} fill="#000" filter={`url(#${id}-grain)`} opacity="0.1" />
            <path className="buddy__rim" d={geometry.path} fill="none" stroke={palette.rim} strokeWidth="0.8" />
            <ellipse className="buddy__shine" cx="33" cy="27" rx="12" ry="7" transform="rotate(-32 33 27)" fill={`url(#${id}-shine)`} />
            <g className="buddy__cheeks" fill="#ffc2cc">
              <ellipse cx={eyes.x - face.cheekDx} cy={face.cheekY} rx="5" ry="3" />
              <ellipse cx={eyes.x + face.cheekDx} cy={face.cheekY} rx="5" ry="3" />
            </g>
            <g className="buddy__eyes">
              {eye(-eyes.gap / 2)}
              {eye(eyes.gap / 2)}
            </g>
            <path className="buddy__mouth" d={`M${eyes.x - 5} ${face.mouthY}Q${eyes.x} ${face.mouthY + 6.5} ${eyes.x + 5} ${face.mouthY}Z`} fill={palette.mouth} />
          </g>
        </g>
      </g>
    </svg>
  );

  const style = { "--buddy-size": `${size}px` };
  const classes = `buddy ${className}`.trim();
  if (onPress) {
    return (
      <button type="button" ref={ref} className={classes} style={style} aria-label={label || record.name} title={label || record.name} onClick={press} data-shape={record.shape} data-mood={shownMood} data-alive={alive || undefined} {...rest}>
        {drawing}
      </button>
    );
  }
  return (
    <span ref={ref} className={classes} style={style} data-shape={record.shape} data-mood={shownMood} data-alive={alive || undefined} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })} {...rest}>
      {drawing}
    </span>
  );
}
