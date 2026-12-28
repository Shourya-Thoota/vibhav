import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { normalizeBuddyProfile } from "./buddy-profile.js";
import { acceptBuddySuggestion, suggestBuddyPreference } from "./buddy-suggestions.js";

// "Remember that?" in a buddy chat (roadmap 20), only when the person turned it on in Settings. The profile is read when the chat opens;
// consider(message) works out an offer on this device from what they just typed; only accept() saves anything, through the same API as
// Settings. A declined offer is not made again until the page is reloaded.
const loadProfile = async () => normalizeBuddyProfile((await api("/api/me/preferences", { cache: "no-store" })).preferences?.buddyProfile);

export function useBuddyOffers(open) {
  const profile = useRef(null);
  const declined = useRef(new Set());
  const [offer, setOffer] = useState(null);
  const [state, setState] = useState("");
  const current = useRef(null);
  current.current = offer;

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    loadProfile().then((loaded) => { if (!cancelled) profile.current = loaded; }, () => { /* no offers this time */ });
    return () => { cancelled = true; };
  }, [open]);

  const consider = useCallback((message) => setOffer(suggestBuddyPreference(message, profile.current, { dismissed: declined.current })), []);
  const clear = useCallback(() => { setOffer(null); setState(""); }, []);
  const decline = useCallback(async () => {
    if (current.current) declined.current.add(current.current.id);
    clear();
  }, [clear]);
  const accept = useCallback(async () => {
    const accepted = current.current;
    if (!accepted) return;
    setState("saving");
    let saved = false;
    try {
      // From the account's own record as it is now: Settings, or another device, may have changed it since this chat opened.
      profile.current = await loadProfile();
      const change = acceptBuddySuggestion(profile.current, accepted);
      if (change) {
        const { preferences } = await api("/api/me/preferences", { method: "PATCH", body: JSON.stringify({ buddyProfile: change }) });
        profile.current = normalizeBuddyProfile(preferences?.buddyProfile);
        saved = true;
      }
    } catch {
      if (current.current === accepted) setState("failed");
      return;
    }
    // A new message or a new chat may have replaced the offer while it was saving.
    if (current.current !== accepted) return;
    setOffer(null);
    setState(saved ? "saved" : "");
  }, []);

  return { offer, state, consider, clear, accept, decline };
}
