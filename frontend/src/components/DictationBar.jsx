import { Check, X } from "lucide-react";
import { DICTATION_GROUPS } from "../dictation-languages.js";

function LanguageOptions({ cloud }) {
  return <>
    <option value="auto">{cloud ? "Detect language" : "Device language"}</option>
    {DICTATION_GROUPS.map(({ label, choices }) => (
      <optgroup key={label} label={label}>
        {choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </optgroup>
    ))}
  </>;
}

// The strip above the composer while dictating (Batch 3B #30): what is happening, in words; the language; Done and Cancel; Try again
// after a failure; and, the first time cloud dictation is available, the question that must be answered before any audio is sent to
// VibhavGPT. The transcript itself goes into the message box, where it can be edited before sending.
export default function DictationBar({
  phase, sound, language, onLanguage, onDone, onCancel, onRetry, onDismiss, issue, consent, onConsent, cloudOn, cloudOff, onCloudChange, maxSeconds,
}) {
  if (consent) {
    return (
      <div className="dictation-bar dictation-bar--consent" role="dialog" aria-labelledby="dictation-consent-title" aria-describedby="dictation-consent-body">
        <p id="dictation-consent-title" className="dictation-bar__title">Use cloud dictation?</p>
        <p id="dictation-consent-body" className="dictation-bar__text">
          Each recording, up to {maxSeconds} seconds, is sent to VibhavOS&apos;s speech
          service to be turned into text and isn&apos;t kept. Built-in dictation uses your browser&apos;s or phone&apos;s own speech recognition
          instead: VibhavOS receives no audio, though your browser or phone maker may process it.
        </p>
        <div className="dictation-bar__actions">
          <button type="button" className="btn btn--primary btn--sm" onClick={() => onConsent("granted")}>Use cloud dictation</button>
          <button type="button" className="btn btn--quiet btn--sm" onClick={() => onConsent("declined")}>Use built-in dictation</button>
        </div>
      </div>
    );
  }
  if (phase === "requesting") return (
    <div className="dictation-bar">
      <p className="dictation-bar__status" role="status">Waiting for microphone permission…</p>
      <button type="button" className="btn btn--quiet btn--sm" onClick={onCancel}>Cancel</button>
    </div>
  );
  const active = phase === "listening" || phase === "recording";
  if (active && !issue) return (
    <div className="voice-session__controls">
      <button type="button" aria-label="Cancel" onClick={onCancel}><X size={18} /></button>
      <span role="status"><i data-sound={sound} />{phase === "recording" ? "Recording" : "Listening"}</span>
      <select aria-label="Dictation language" value={language} onChange={event => onLanguage(event.target.value)}>
        <LanguageOptions cloud={cloudOn} />
      </select>
      <button type="button" className="voice-session__finish" aria-label="Finish dictation" onClick={onDone}><Check size={19} /></button>
    </div>
  );
  const status = issue?.message
    ?? (phase === "transcribing" ? "Transcribing…" : "");
  return (
    <div className="dictation-bar" data-phase={issue ? "error" : phase}>
      <p className="dictation-bar__status" role={issue ? "alert" : "status"} aria-live="polite">
        {!issue && <span className="vg-loader vg-loader--inline" aria-hidden="true" />}
        {status}
      </p>
      <div className="dictation-bar__actions">
        <label className="dictation-bar__language">
          <span className="sr-only">Dictation language</span>
          <select value={language} onChange={(event) => onLanguage(event.target.value)} disabled={active || phase === "transcribing"}>
            <LanguageOptions cloud={cloudOn} />
          </select>
        </label>
        {cloudOn && !active && phase !== "transcribing" && <button type="button" className="btn btn--quiet btn--sm" onClick={() => onCloudChange("declined")}>Turn off cloud dictation</button>}
        {cloudOff && !active && phase !== "transcribing" && <button type="button" className="btn btn--quiet btn--sm" onClick={() => onCloudChange("")}>Use cloud dictation</button>}
        {issue?.retry && <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}>Try again</button>}
        {issue && <button type="button" className="btn btn--quiet btn--sm" onClick={onDismiss}>Dismiss</button>}
        {(active || phase === "transcribing") && <button type="button" className="btn btn--quiet btn--sm" onClick={onCancel}>Cancel</button>}
        {active && <button type="button" className="btn btn--primary btn--sm" onClick={onDone}>Done</button>}
      </div>
    </div>
  );
}
