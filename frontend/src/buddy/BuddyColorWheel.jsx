import { useEffect, useRef, useState } from "react";
import { hexToHsv, hsvToHex } from "./buddy-model.js";

// The custom-colour wheel in the buddy editor: a disc where the angle is the hue (red at the top, clockwise) and the distance from the
// centre is the saturation, with a brightness slider beside it. Drag or click anywhere on the disc; with the keyboard, the disc's handle
// takes Left/Right for hue and Up/Down for saturation (Shift for bigger steps), and the brightness slider is a plain range input.
// It reports "#rrggbb" through onChange; the hex and RGB fields next to it follow the same colour, and it follows them.
//
// Hue and saturation are kept here between changes, because a colour alone loses them: a grey has no hue, and black has no saturation.

const HUE_STEP = 5;
const SAT_STEP = 0.05;

export default function BuddyColorWheel({ color, onChange, disabled = false }) {
  const disc = useRef(null);
  const [hsv, setHsv] = useState(() => hexToHsv(color));
  // When the colour changes from outside (a preset, the hex or RGB fields), take its position, unless it is the colour already shown.
  useEffect(() => { setHsv((current) => (hsvToHex(current) === color ? current : hexToHsv(color))); }, [color]);

  const choose = (next) => {
    setHsv(next);
    const hex = hsvToHex(next);
    if (hex !== color) onChange(hex);
  };

  const fromPointer = (event) => {
    const box = disc.current.getBoundingClientRect();
    const radius = box.width / 2;
    const dx = event.clientX - (box.left + radius);
    const dy = event.clientY - (box.top + radius);
    const h = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
    const s = Math.min(1, Math.hypot(dx, dy) / radius);
    choose({ h, s, v: hsv.v || 1 });
  };

  const onPointerDown = (event) => {
    if (disabled || event.button > 0) return;
    event.preventDefault();
    disc.current.setPointerCapture?.(event.pointerId);
    disc.current.querySelector(".buddy-wheel__handle")?.focus({ preventScroll: true });
    fromPointer(event);
  };
  const onPointerMove = (event) => {
    if (disabled || !disc.current.hasPointerCapture?.(event.pointerId)) return;
    fromPointer(event);
  };

  const onKeyDown = (event) => {
    if (disabled) return;
    const big = event.shiftKey ? 3 : 1;
    const moves = {
      ArrowRight: { h: hsv.h + HUE_STEP * big },
      ArrowLeft: { h: hsv.h - HUE_STEP * big },
      ArrowUp: { s: hsv.s + SAT_STEP * big },
      ArrowDown: { s: hsv.s - SAT_STEP * big },
      Home: { s: 0 },
      End: { s: 1 },
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    const next = { ...hsv, ...move };
    choose({ h: ((next.h % 360) + 360) % 360, s: Math.min(1, Math.max(0, next.s)), v: hsv.v || 1 });
  };

  const angle = (hsv.h * Math.PI) / 180;
  const handle = { left: `${50 + 50 * hsv.s * Math.sin(angle)}%`, top: `${50 - 50 * hsv.s * Math.cos(angle)}%` };
  const pure = hsvToHex({ h: hsv.h, s: hsv.s, v: 1 });
  const hueName = Math.round(hsv.h);
  const satName = Math.round(hsv.s * 100);

  return (
    <div className="buddy-wheel" data-disabled={disabled || undefined}>
      <div
        ref={disc}
        className="buddy-wheel__disc"
        style={{ "--wheel-dim": String(1 - hsv.v) }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        data-testid="buddy-wheel"
      >
        <span
          className="buddy-wheel__handle"
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label="Colour wheel: Left and Right change the hue, Up and Down the strength"
          aria-valuemin={0}
          aria-valuemax={359}
          aria-valuenow={hueName}
          aria-valuetext={`Hue ${hueName} degrees, strength ${satName}%`}
          aria-disabled={disabled || undefined}
          style={{ ...handle, background: color }}
          onKeyDown={onKeyDown}
        />
      </div>
      <label className="buddy-wheel__brightness">
        <span>Brightness</span>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={Math.round(hsv.v * 100)}
          disabled={disabled}
          aria-label="Brightness"
          style={{ "--wheel-pure": pure }}
          onChange={(event) => choose({ ...hsv, v: Number(event.target.value) / 100 })}
        />
      </label>
    </div>
  );
}
