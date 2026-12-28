import { useCallback, useEffect, useRef, useState } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { recognitionLanguage } from "./dictation-prefs.js";

// Speech-to-text for the composer. By default it uses the recognizer the
// browser or phone provides: the browser's speech recognition on the web, and
// the phone's recognizer through the native SpeechRecognition plugin in the
// Android app (its WebView has no web speech API). That recognizer belongs to
// the browser or phone maker, not VibhavGPT, and it is not guaranteed to run
// locally: some browsers send the audio to their maker's speech service, under
// that company's privacy policy. VibhavGPT itself never receives audio on this
// path, only the text the person chooses to send.
//
// Batch 3B #30 adds, on top: a chosen recognition language
// (saved by dictation-prefs.js), Cancel, Try again
// after a failure, and listening that resumes when the browser ends a
// session on a pause. This file never records audio itself or sends anything to
// VibhavGPT; the optional cloud path is a separate module (dictation-cloud.js) that runs
// only with the server's switch on and the person's consent.
const NativeSpeech = registerPlugin("SpeechRecognition");

// Brave has the speech recognition API but no speech service behind it (that service needs a Google key that Brave does not ship), so
// every attempt ends in a "network" error even when the device is online. Verified in Brave: the events are start, audiostart,
// audioend, error "network", end, with navigator.onLine true. The mic is not offered there, rather than offered and failing.
export function isBrave() {
  return typeof navigator !== "undefined" && Boolean(navigator.brave) && typeof navigator.brave.isBrave === "function";
}

function webRecognizer() {
  if (typeof window === "undefined") return null;
  if (isBrave()) return null;
  // The Windows app (Electron) exposes the API, but it has no recognition
  // service behind it and every attempt fails, so the mic stays hidden there.
  if (/\bElectron\//.test(navigator.userAgent)) return null;
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

function nativeSpeechAvailable() {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("SpeechRecognition");
}

export function dictationSupported() {
  return nativeSpeechAvailable() || Boolean(webRecognizer());
}

// Recognizers can split a single Chinese or Japanese phrase across results.
const compactEnd = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー。，、！？]$/u;
const compactStart = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
export function joinDictation(base, spoken) {
  const text = spoken.trim();
  if (!text) return base;
  if (!base) return text;
  const compact = compactEnd.test(base) && compactStart.test(text);
  return compact || /\s$/.test(base) || /^[.,!?;:…。！？।、，：；،؛؟۔]/u.test(text) ? `${base}${text}` : `${base} ${text}`;
}

// Failures worth offering Try again for; a blocked microphone or an unsupported browser is not fixed by retrying.
export function retryableDictationError(code) {
  return ["no-speech", "network", "unknown", "cloud", "language-not-supported"].includes(code);
}

// Chrome ends a continuous session after a pause or about a minute. While the
// person has not pressed Stop, listening resumes, up to this long in total.
export const DICTATION_MAX_MS = 3 * 60_000;

// What each reason means, in words. The browser reports one code, "network", both for being offline and for its speech service being
// unreachable, so the device's own online state decides which of the two it is.
export function describeDictationError(code, { online = true, secure = true } = {}) {
  if (!secure) return "Dictation needs a secure (HTTPS) connection to this site.";
  switch (code) {
    case "not-allowed": return "Microphone access is blocked. Allow it in your browser or phone settings to speak a message.";
    case "service-not-allowed": return "This browser doesn't allow speech recognition here. Type your message, or try another browser.";
    case "audio-capture": return "No microphone was found. Check that one is connected and chosen in your system settings.";
    case "no-speech": return "No speech was heard. Check your microphone, then try again.";
    case "network":
      return online
        ? "This browser's speech service isn't available right now, although you are online. Type your message, or try another browser."
        : "You appear to be offline. Dictation needs a connection to your browser's speech service. Check your connection and try again.";
    case "language-not-supported": return "This device can’t transcribe that language. Choose another language and try again.";
    case "aborted": return "";
    default: return "Speech recognition stopped unexpectedly. Try again.";
  }
}

// onTranscript receives the full text heard since Start each time it changes
// (across resumed sessions); the caller merges it with the draft. onError gets
// the message and the code, so the caller can offer Try again where it helps.
export function useDictation({ onTranscript, onError, language = "auto" }) {
  const [sound, setSound] = useState(false);
  const [listening, setListening] = useState(false);
  const [supported] = useState(dictationSupported);
  const recognitionRef = useRef(null);
  const generation = useRef(0);
  const listenersRef = useRef([]);
  // Results that land after stop() (or after unmount) are dropped, so a sent
  // message can't be refilled by a late final result.
  const activeRef = useRef(false);
  // Text from earlier sessions of this dictation (Chrome ends a session on a pause; listening resumes), and when it began.
  const committedRef = useRef("");
  const heardRef = useRef("");
  const startedAtRef = useRef(0);
  const callbacks = useRef({ onTranscript, onError, language });
  callbacks.current = { onTranscript, onError, language };

  const clearNative = useCallback(() => {
    listenersRef.current.forEach((listener) => listener.remove?.());
    listenersRef.current = [];
  }, []);

  const finish = useCallback(() => {
    generation.current++;
    activeRef.current = false;
    recognitionRef.current = null;
    clearNative();
    setListening(false);
    setSound(false);
  }, [clearNative]);

  const fail = useCallback((code) => {
    // Silence after something was already heard is the natural end of a resumed session, not a failure.
    if (code === "no-speech" && heardRef.current.trim()) { finish(); return; }
    finish();
    // A manual stop is not an error. Silence is told gently, so the person knows nothing was heard.
    const message = describeDictationError(code, { online: typeof navigator === "undefined" || navigator.onLine !== false, secure: typeof window === "undefined" || window.isSecureContext !== false });
    if (message) callbacks.current.onError?.(message, code);
  }, [finish]);

  const stop = useCallback(() => {
    const recognition = recognitionRef.current;
    activeRef.current = false;
    if (recognition) {
      try { recognition.stop(); } catch { /* already stopped */ }
    } else if (nativeSpeechAvailable()) {
      void NativeSpeech.stop().catch(() => null);
    }
    finish();
  }, [finish]);

  // Cancel: like Stop, but the recognizer is aborted, so no late result arrives; the caller puts the draft back.
  const cancel = useCallback(() => {
    const recognition = recognitionRef.current;
    activeRef.current = false;
    if (recognition) {
      try { recognition.abort(); } catch { /* already stopped */ }
    } else if (nativeSpeechAvailable()) {
      void NativeSpeech.stop().catch(() => null);
    }
    finish();
  }, [finish]);

  const report = useCallback((sessionText) => {
    heardRef.current = joinDictation(committedRef.current, sessionText);
    callbacks.current.onTranscript?.(heardRef.current);
  }, []);

  const startNative = useCallback(async () => {
    const session = ++generation.current;
    const current = () => generation.current === session && activeRef.current;
    clearNative();
    activeRef.current = true;
    setListening(true);
    try {
      const permission = await NativeSpeech.checkPermissions().catch(() => null);
      if (!current()) return;
      let state = permission?.speechRecognition;
      if (state !== "granted") state = (await NativeSpeech.requestPermissions().catch(() => null))?.speechRecognition;
      if (!current()) return;
      if (state !== "granted") return fail("not-allowed");
      const { available } = await NativeSpeech.available().catch(() => ({ available: false }));
      if (!current()) return;
      if (!available) return fail("service-not-allowed");
      for (const [name, callback] of [
        ["partialResults", ({ matches }) => { if (current() && matches?.[0] != null) report(matches[0]); }],
        ["listeningState", ({ status }) => { if (current() && status === "stopped") finish(); }],
      ]) {
        const listener = await NativeSpeech.addListener(name, callback);
        if (!current()) { await listener.remove(); return; }
        listenersRef.current.push(listener);
      }
      await NativeSpeech.start({ language: recognitionLanguage(callbacks.current.language), partialResults: true, popup: false });
      if (!current() && !activeRef.current) await NativeSpeech.stop();
    } catch (error) {
      if (current()) fail(/permission/i.test(error?.message ?? "") ? "not-allowed" : "unknown");
    }
  }, [clearNative, fail, finish, report]);

  const startWeb = useCallback(() => {
    const Recognition = webRecognizer();
    if (!Recognition) return fail("service-not-allowed");
    const recognition = new Recognition();
    recognition.lang = recognitionLanguage(callbacks.current.language);
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    // Chrome on Android repeats earlier phrases in continuous mode, so there it
    // listens for one utterance and stops on the pause, like the keyboard mic.
    recognition.continuous = !/Android/i.test(navigator.userAgent);
    recognition.onsoundstart = () => { if (recognitionRef.current === recognition) setSound(true); };
    recognition.onsoundend = () => { if (recognitionRef.current === recognition) setSound(false); };
    recognition.onresult = (event) => {
      if (!activeRef.current || recognitionRef.current !== recognition) return;
      let text = "";
      for (let index = 0; index < event.results.length; index += 1) text = joinDictation(text, event.results[index][0].transcript);
      // Ignore a replay of the previous session after a browser restart.
      const previous = committedRef.current.trim();
      if (previous && (text.trim() === previous || text.startsWith(previous + " "))) text = text.trim().slice(previous.length);
      report(text);
    };
    recognition.onerror = (event) => { if (recognitionRef.current === recognition) fail(event.error); };
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      // Ended by the browser on a pause, not by the person: resume, keeping what was heard, until the overall limit.
      if (activeRef.current && recognition.continuous && Date.now() - startedAtRef.current < DICTATION_MAX_MS) {
        setSound(false);
        committedRef.current = heardRef.current;
        startWeb();
        return;
      }
      finish();
    };
    recognitionRef.current = recognition;
    activeRef.current = true;
    setListening(true);
    try {
      recognition.start();
    } catch {
      fail("unknown");
    }
  }, [fail, finish, report]);

  useEffect(() => {
    const current = recognitionRef.current;
    if (activeRef.current && current && current.lang !== recognitionLanguage(language)) {
      committedRef.current = heardRef.current;
      recognitionRef.current = null;
      try { current.abort(); } catch { /* ended while switching */ }
      startWeb();
    }
  }, [language, startWeb]);

  const start = useCallback(() => {
    if (activeRef.current) return;
    committedRef.current = "";
    heardRef.current = "";
    startedAtRef.current = Date.now();
    if (nativeSpeechAvailable()) void startNative();
    else startWeb();
  }, [startNative, startWeb]);

  useEffect(() => () => {
    generation.current++;
    if (!activeRef.current) return;
    activeRef.current = false;
    try { recognitionRef.current?.abort(); } catch { /* already stopped */ }
    if (nativeSpeechAvailable()) void NativeSpeech.stop().catch(() => null);
    listenersRef.current.forEach((listener) => listener.remove?.());
  }, []);

  useEffect(() => {
    if (!listening) return;
    const timer = setTimeout(stop, DICTATION_MAX_MS);
    window.addEventListener("pagehide", stop);
    return () => { clearTimeout(timer); window.removeEventListener("pagehide", stop); };
  }, [listening, stop]);
  return { supported, sound, listening, start, stop, cancel };
}
