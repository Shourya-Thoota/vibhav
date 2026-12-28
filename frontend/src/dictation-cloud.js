import { useCallback, useEffect, useRef, useState } from "react";
import { readCloudConsent } from "./dictation-prefs.js";
import { API_BASE } from "./api.js";

// Optional cloud dictation (Batch 3B #30). Records one short clip with the microphone and sends it to VibhavGPT's server
// (src/dictation), which forwards it once for transcription and keeps nothing. Used only when BOTH the server reports it is on
// (GET /api/dictation/config, asked the first time the mic is pressed, not on every page load) AND the person agreed on this device
// (dictation-prefs.js). Every request carries that consent, and the server refuses one without it. Otherwise the composer uses the
// browser's or phone's own recognizer in dictation.js, which sends nothing to VibhavGPT (the browser or phone maker may still process
// the audio on its own servers).

let configPromise = null;
/** Whether the server has cloud dictation on. Asked once per page; any failure means off. */
export function fetchCloudDictationConfig(fetchImpl = fetch) {
  configPromise ??= fetchImpl(`${API_BASE}/api/dictation/config`, { credentials: "include" })
    .then((response) => (response.ok ? response.json() : { cloud: false }))
    .then((body) => ({ cloud: body?.cloud === true, maxSeconds: Number(body?.maxSeconds) || 60 }))
    .catch(() => ({ cloud: false, maxSeconds: 60 }));
  return configPromise;
}
export function resetCloudDictationConfig() { configPromise = null; }

export function cloudRecordingSupported() {
  return typeof window !== "undefined" && typeof window.MediaRecorder === "function" && Boolean(navigator.mediaDevices?.getUserMedia);
}

/** The recording format: Opus in WebM where the browser has it (Chromium, Firefox), MP4/AAC otherwise (Safari). */
export function pickRecordingType(isSupported = (type) => window.MediaRecorder?.isTypeSupported?.(type)) {
  return ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"].find((type) => isSupported(type)) ?? "";
}

/** Sends one clip. Resolves to the text; rejects with an Error whose message is already in words for the person. */
export async function uploadDictationClip(blob, { language = "auto", signal, fetchImpl = fetch } = {}) {
  const form = new FormData();
  form.append("language", language);
  form.append("audio", blob, "dictation");
  let response;
  try {
    response = await fetchImpl(`${API_BASE}/api/dictation/transcribe`, { method: "POST", credentials: "include", headers: { "x-dictation-consent": "granted" }, body: form, signal });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new Error("The speech service couldn't be reached. Check your connection, then try again.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "The speech service couldn't transcribe that. Try again.");
  return String(body.text ?? "").trim();
}

// state: "idle" | "requesting" | "recording" | "transcribing". A failed upload keeps the clip, so Try again resends it without re-recording.
export function useCloudDictation({ onTranscript, onError, language = "auto", maxSeconds = 60 }) {
  const [state, setState] = useState("idle");
  const [canRetry, setCanRetry] = useState(false);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const clipRef = useRef(null);
  const abortRef = useRef(null);
  const timerRef = useRef(0);
  // A permission prompt can outlive both the recording and the component.
  const session = useRef(null);
  const callbacks = useRef({ onTranscript, onError, language });
  callbacks.current = { onTranscript, onError, language };

  const releaseMic = useCallback(() => {
    window.clearTimeout(timerRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recorderRef.current = null;
  }, []);

  // Storage events arrive asynchronously. Recheck at the point of upload,
  // including retries, so a pending recorder callback cannot outrun withdrawal.
  const checkConsent = useCallback(() => {
    if (readCloudConsent() === "granted") return true;
    clipRef.current = null;
    setCanRetry(false);
    setState("idle");
    callbacks.current.onError?.("Cloud dictation needs permission on this device. No audio was sent.", "consent");
    return false;
  }, []);

  const send = useCallback(async (clip) => {
    if (!checkConsent()) return;
    setState("transcribing");
    setCanRetry(false);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const text = await uploadDictationClip(clip, { language: callbacks.current.language, signal: controller.signal });
      if (controller.signal.aborted) return;
      clipRef.current = null;
      setState("idle");
      if (text) callbacks.current.onTranscript?.(text);
      else callbacks.current.onError?.("No speech was heard. Check your microphone, then try again.", "no-speech");
    } catch (error) {
      if (controller.signal.aborted || error?.name === "AbortError") return;
      setState("idle");
      setCanRetry(true);
      callbacks.current.onError?.(error.message, "cloud");
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [checkConsent]);

  const start = useCallback(async () => {
    if (session.current || abortRef.current || !checkConsent()) return;
    const token = Symbol();
    session.current = token;
    clipRef.current = null;
    setCanRetry(false);
    setState("requesting");
    const fail = (code) => {
      if (session.current !== token) return;
      session.current = null;
      releaseMic();
      setState("idle");
      callbacks.current.onError?.(null, code);
    };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      if (session.current !== token || !checkConsent()) {
        if (session.current === token) session.current = null;
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const mimeType = pickRecordingType();
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
      recorderRef.current = recorder;
      const chunks = [];
      recorder.ondataavailable = (event) => { if (session.current === token && event.data?.size) chunks.push(event.data); };
      recorder.onerror = () => fail("audio-capture");
      recorder.onstop = () => {
        if (session.current !== token) return;
        const clip = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
        session.current = null;
        releaseMic();
        clipRef.current = clip;
        void send(clip);
      };
      recorder.start();
      setState("recording");
      timerRef.current = window.setTimeout(() => {
        if (session.current === token && recorder.state === "recording") recorder.stop();
      }, maxSeconds * 1000);
    } catch (error) {
      fail(error?.name === "NotAllowedError" ? "not-allowed" : error?.name === "NotFoundError" ? "audio-capture" : "unknown");
    }
  }, [checkConsent, maxSeconds, releaseMic, send]);

  const stop = useCallback(() => {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }, []);

  const discard = useCallback(() => {
    session.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
    clipRef.current = null;
    const recorder = recorderRef.current;
    if (recorder?.state === "recording") recorder.stop();
    releaseMic();
  }, [releaseMic]);

  const cancel = useCallback(() => {
    discard();
    setCanRetry(false);
    setState("idle");
  }, [discard]);

  const retry = useCallback(() => {
    if (clipRef.current && !abortRef.current && !session.current) void send(clipRef.current);
  }, [send]);

  useEffect(() => {
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      discard();
    };
  }, [cancel, discard]);

  return { state, canRetry, start, stop, cancel, retry };
}
