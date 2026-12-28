import { useId } from "react";
import "./switch.css";

/** The switch's drawing alone, for rows that are already a switch (menu items, the phone sheet). */
export function SwitchTrack({ on, className = "" }) {
  return <span className={`ui-switch__track ${className}`.trim()} data-on={on || undefined} aria-hidden="true" />;
}

/** The one on/off switch: a native checkbox with role="switch". `label` is visible; `ariaLabel` names it when nothing visible does. */
export function Switch({ checked, onChange, ariaLabel, label, description, text, ariaDescribedBy, disabled = false, className = "" }) {
  const descriptionId = useId();
  return (
    <label className={`ui-switch ${className}`.trim()}>
      {label && (
        <span className="ui-switch__text">
          <strong>{label}</strong>
          {description && <small id={descriptionId}>{description}</small>}
        </span>
      )}
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={onChange} aria-label={ariaLabel || label}
        aria-describedby={ariaDescribedBy || (description ? descriptionId : undefined)} />
      <span className="ui-switch__track" aria-hidden="true" />
      {text && <span className="ui-switch__text">{text}</span>}
    </label>
  );
}
