import { useCallback, useEffect, useRef, useState } from "react";
import { localTimeZone } from "./review-model.js";

// The server computes due dates. Only invalidate its snapshot when the
// browser's calendar changes, without remounting an editor or a practice run.
const calendar = () => localTimeZone() + "/" + new Date().toDateString();

export function useStudySnapshot(read, fallback) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const loadedFor = useRef("");
  const replace = useCallback((value) => {
    generation.current++;
    setData(value);
    setError("");
  }, []);
  const load = useCallback(async () => {
    const request = ++generation.current;
    loadedFor.current = calendar();
    try {
      const value = await read();
      if (request === generation.current) replace(value);
    } catch (failure) {
      if (request !== generation.current) return;
      loadedFor.current = "";
      setError(failure?.message || fallback);
    }
  }, [read, fallback, replace]);

  useEffect(() => {
    let timer;
    function check() {
      clearTimeout(timer);
      if (document.hidden) return;
      if (loadedFor.current !== calendar()) void load();
      // Local midnight can be 23 or 25 hours away during a DST change.
      const midnight = new Date();
      midnight.setHours(24, 0, 0, 0);
      timer = setTimeout(check, Math.max(100, midnight.getTime() - Date.now() + 100));
    }
    void load();
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("online", check);
    return () => {
      generation.current++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("online", check);
    };
  }, [load]);

  return { data, error, load, replace };
}
