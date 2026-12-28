// Dictation preferences kept on this device (Batch 3B #30): the recognition language, and whether the person agreed to cloud
// dictation. Kept apart from dictation.js so that file stays free of storage, network and recording code.

import { DICTATION_LANGUAGES } from "./dictation-languages.js";
export { DICTATION_LANGUAGES };

const LANGUAGE_KEY = "vibhavgpt-dictation-language";
const CONSENT_KEY = "vibhavgpt-dictation-cloud-consent";

export function readDictationLanguage() {
  try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    return DICTATION_LANGUAGES.some((item) => item.id === saved) ? saved : "auto";
  } catch { return "auto"; }
}
export function writeDictationLanguage(id) {
  try { localStorage.setItem(LANGUAGE_KEY, id); } catch { /* storage blocked */ }
}
/** The tag given to the recognizer: the chosen language, or the device's. */
export function recognitionLanguage(choice, deviceLanguage = typeof navigator === "undefined" ? "en-US" : navigator.language) {
  return choice && choice !== "auto" ? choice : deviceLanguage || "en-US";
}

/** "granted", "declined" or "" (not asked yet). Consent is per device and can be withdrawn from the dictation bar. */
export function watchCloudConsent(onChange) {
  const sync = (event) => {
    // Process each withdrawal even if permission is granted again immediately.
    if (event.storageArea !== window.localStorage) return;
    if (event.key === CONSENT_KEY || event.key === null) onChange(event.newValue ?? "");
  };
  window.addEventListener("storage", sync);
  return () => window.removeEventListener("storage", sync);
}

export function readCloudConsent() {
  try { return localStorage.getItem(CONSENT_KEY) ?? ""; } catch { return ""; }
}
export function writeCloudConsent(value) {
  try { if (value) localStorage.setItem(CONSENT_KEY, value); else localStorage.removeItem(CONSENT_KEY); } catch { /* storage blocked */ }
}

