import { useEffect, useId, useState } from "react";
import { Segmented } from "../components/ui.jsx";
import {
  BUDDY_COLORS, BUDDY_NAME_MAX, BUDDY_SHAPES, buddyNameIssue, cleanBuddyName, colorLabel, hexToRgb, normalizeBuddy, parseHexInput, rgbToHex, shapeLabel,
} from "./buddy-model.js";
import BuddyColorWheel from "./BuddyColorWheel.jsx";
import BuddyFigure from "./BuddyFigure.jsx";

// The buddy editor, shared by the welcome survey and Settings > Appearance. Colour: eight presets, or any colour from the wheel, the hex
// field or the R, G and B fields, which all follow one another and the preview.
// It is controlled: it shows `value` and reports every change
// through `onChange(next)` with a whole, normalized record; the caller decides when to save. The preview on the left is the real drawing,
// so what you see is what appears across the workspace.
//
// hint: a line under the on/off choice (the survey says where to change it later; Settings needs none).
// enabledLabels: the words for the on/off choice ("Show" / "Hide" in Settings, "Bring it along" / "No buddy" in the survey).
// nameError: a refusal from the server for the name (Batch 4, #21). Links and email addresses are caught here as they are typed; every
// other check (the word list, look-alike letters, spacing) is the server's, so its message comes back through this.

const RGB = [
  { key: "r", label: "R" },
  { key: "g", label: "G" },
  { key: "b", label: "B" },
];

export default function BuddyCustomizer({ value, onChange, enabledLabels = { on: "Show", off: "Hide" }, disabled = false, toggleLabel = "Show your buddy", hint = "", nameError = "" }) {
  const buddy = normalizeBuddy(value);
  const uid = useId().replace(/:/g, "");
  const set = (change) => onChange(normalizeBuddy({ ...buddy, ...change }));

  // The name field keeps what is typed (so a trailing space or a half-typed word is not snapped away); the record gets the cleaned name.
  const [nameText, setNameText] = useState(buddy.name);
  const nameProblem = buddyNameIssue(nameText) || nameError;
  useEffect(() => { setNameText((current) => (cleanBuddyName(current) === buddy.name ? current : buddy.name)); }, [buddy.name]);

  // The hex and RGB fields can hold a half-typed value; the colour changes only when what is typed is a whole colour.
  const [hexText, setHexText] = useState(buddy.color);
  const [rgbText, setRgbText] = useState(() => toRgbText(buddy.color));
  useEffect(() => {
    setHexText((current) => (parseHexInput(current) === buddy.color ? current : buddy.color));
    setRgbText((current) => (rgbFromText(current) === buddy.color ? current : toRgbText(buddy.color)));
  }, [buddy.color]);

  const hexValid = parseHexInput(hexText) !== null;
  const presetChosen = BUDDY_COLORS.some((color) => color.hex === buddy.color);
  const off = !buddy.enabled;

  return (
    <div className="buddy-editor">
      <figure className="buddy-editor__stage" data-off={off || undefined} aria-live="polite">
        <BuddyFigure buddy={buddy} size={120} alive={!off} />
        <figcaption>
          <p className="buddy-editor__name">{buddy.name}</p>
          <p className="buddy-editor__status">{off ? "Hidden" : `${shapeLabel(buddy.shape)}, ${colorLabel(buddy.color).toLowerCase()}`}</p>
        </figcaption>
      </figure>

      <div className="buddy-editor__controls">
        <div>
          <span className="buddy-editor__label" id={`${uid}-toggle`}>{toggleLabel}</span>
          <Segmented
            label={toggleLabel}
            value={buddy.enabled ? "on" : "off"}
            onChange={(next) => set({ enabled: next === "on" })}
            disabled={disabled}
            options={[{ value: "on", label: enabledLabels.on }, { value: "off", label: enabledLabels.off }]}
          />
          {hint && <p className="buddy-editor__hint">{hint}</p>}
        </div>

        <div className="buddy-editor__more" data-off={off || undefined}>
          <div className="buddy-editor__controls">
            <div>
              <label className="buddy-editor__label" htmlFor={`${uid}-name`}>Name</label>
              <input
                id={`${uid}-name`}
                className="buddy-editor__name-input"
                value={nameText}
                maxLength={BUDDY_NAME_MAX}
                autoComplete="off"
                spellCheck={false}
                disabled={disabled}
                placeholder="Vibhav"
                aria-invalid={nameProblem ? true : undefined}
                aria-describedby={nameProblem ? `${uid}-name-error` : undefined}
                onChange={(event) => {
                  setNameText(event.target.value);
                  set({ name: event.target.value });
                }}
                onBlur={() => setNameText(buddy.name)}
              />
              {nameProblem && <p id={`${uid}-name-error`} className="buddy-editor__name-error" role="alert">{nameProblem}</p>}
            </div>

            <fieldset disabled={disabled}>
              <legend>Shape</legend>
              <div className="buddy-shapes" role="radiogroup" aria-label="Shape" onKeyDown={(event) => arrowChoose(event, BUDDY_SHAPES.map((shape) => shape.id), buddy.shape, (id) => set({ shape: id }))}>
                {BUDDY_SHAPES.map((shape) => (
                  <button
                    key={shape.id}
                    type="button"
                    role="radio"
                    className="buddy-shape"
                    aria-checked={buddy.shape === shape.id}
                    tabIndex={buddy.shape === shape.id ? 0 : -1}
                    data-value={shape.id}
                    onClick={() => set({ shape: shape.id })}
                  >
                    <BuddyFigure buddy={{ ...buddy, shape: shape.id, enabled: true }} size={40} />
                    <span>{shape.label}</span>
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset disabled={disabled}>
              <legend>Colour</legend>
              <div className="buddy-swatches" role="radiogroup" aria-label="Preset colours" onKeyDown={(event) => arrowChoose(event, BUDDY_COLORS.map((color) => color.hex), buddy.color, (hex) => set({ color: hex }))}>
                {BUDDY_COLORS.map((color) => (
                  <button
                    key={color.id}
                    type="button"
                    role="radio"
                    className="buddy-swatch"
                    style={{ "--swatch": color.hex }}
                    aria-checked={buddy.color === color.hex}
                    // One tab stop for the group: the chosen preset, or the first one while a custom colour is chosen.
                    tabIndex={buddy.color === color.hex || (!presetChosen && color.id === BUDDY_COLORS[0].id) ? 0 : -1}
                    data-value={color.hex}
                    aria-label={color.label}
                    title={color.label}
                    onClick={() => set({ color: color.hex })}
                  />
                ))}
              </div>

              <div className="buddy-custom" role="group" aria-label="Custom colour" data-custom={!presetChosen || undefined}>
                <BuddyColorWheel color={buddy.color} onChange={(hex) => set({ color: hex })} disabled={disabled} />
                <div className="buddy-custom__fields">
                <label>
                  <span>Hex</span>
                  <input
                    type="text"
                    inputMode="text"
                    value={hexText}
                    maxLength={7}
                    spellCheck={false}
                    autoComplete="off"
                    aria-label="Hex colour"
                    aria-invalid={!hexValid}
                    onChange={(event) => {
                      setHexText(event.target.value);
                      const parsed = parseHexInput(event.target.value);
                      if (parsed) set({ color: parsed });
                    }}
                    onBlur={() => setHexText(buddy.color)}
                  />
                </label>
                {RGB.map((channel) => (
                  <label key={channel.key}>
                    <span>{channel.label}</span>
                    <input
                      type="number"
                      min={0}
                      max={255}
                      step={1}
                      inputMode="numeric"
                      value={rgbText[channel.key]}
                      aria-label={`${channel.label === "R" ? "Red" : channel.label === "G" ? "Green" : "Blue"}, 0 to 255`}
                      aria-invalid={!channelValid(rgbText[channel.key])}
                      onChange={(event) => {
                        const next = { ...rgbText, [channel.key]: event.target.value };
                        setRgbText(next);
                        const color = rgbFromText(next);
                        if (color) set({ color });
                      }}
                      onBlur={() => setRgbText(toRgbText(buddy.color))}
                    />
                  </label>
                ))}
                </div>
              </div>
            </fieldset>
          </div>
        </div>
      </div>
    </div>
  );
}

// Arrow keys move the choice within a radio group (and focus with it), as in the app's other choice groups.
function arrowChoose(event, values, current, choose) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const at = values.indexOf(current);
  const next = values[((at < 0 ? (step > 0 ? -1 : 0) : at) + step + values.length) % values.length];
  choose(next);
  event.currentTarget.querySelector(`[data-value="${CSS.escape(next)}"]`)?.focus();
}

function toRgbText(hex) {
  const rgb = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  return { r: String(rgb.r), g: String(rgb.g), b: String(rgb.b) };
}

const channelValid = (text) => /^\d{1,3}$/.test(String(text).trim()) && Number(text) <= 255;

// "#rrggbb" when all three channels are whole numbers from 0 to 255, otherwise null.
function rgbFromText(text) {
  if (!RGB.every((channel) => channelValid(text[channel.key]))) return null;
  return rgbToHex({ r: Number(text.r), g: Number(text.g), b: Number(text.b) });
}
