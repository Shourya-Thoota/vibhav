import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.js";
import { buddySurfaceActive, DEFAULT_BUDDY, normalizeBuddy } from "./buddy-model.js";
import BuddyFigure from "./BuddyFigure.jsx";

// The buddy for the whole signed-in app. One provider, mounted once around the workspace, loads the account's buddy and keeps it; every
// surface reads it from here and decides whether to show it with <BuddySlot surface="...">, so adding the buddy to a new part of the
// site later is one slot and one entry in BUDDY_SURFACES (buddy-model.js), not a new fetch or a new setting.
//
// The account is the source of truth (account_preferences.buddy, through /api/me/preferences). This device keeps a copy per account, so
// the first paint after a reload already shows the right buddy (or none) instead of flashing the default. That copy is only for showing:
// `status` says whether the account's own record has arrived ("ready"), is on its way ("loading") or could not be read ("error"), and the
// editors (the welcome survey, Settings) use it so a stand-in is never mistaken for what the person chose.
//
// Saves are partial: only the fields that changed are sent, and the server merges them into the saved record in one statement. Within one
// client the writes are sent one at a time, in order, with changes made meanwhile merged into the next write, so the latest choice always
// wins on the server, on screen and in this device's copy.

const cacheKey = (userId) => `vibhavgpt-buddy:${userId}`;

function readCached(userId) {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(cacheKey(userId));
    return raw ? normalizeBuddy(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeCached(userId, buddy) {
  if (!userId) return;
  try { localStorage.setItem(cacheKey(userId), JSON.stringify(buddy)); } catch { /* this device only */ }
}

// Quick-hide (Phase 2): tucking the buddy away is a choice for this device only, kept per account. It never changes the account's
// buddy (enabled stays as saved, so other devices are unaffected); the buddy waits as a small tab at the edge of the screen until it is
// brought back. Turning the buddy off everywhere is still Settings › Appearance › Show your buddy.
const tuckKey = (userId) => `vibhavgpt-buddy-tucked:${userId}`;
function readTucked(userId) {
  if (!userId) return false;
  try { return localStorage.getItem(tuckKey(userId)) === "1"; } catch { return false; }
}

const BuddyContext = createContext(null);

export function BuddyProvider({ userId, children }) {
  const [buddy, setBuddy] = useState(() => readCached(userId) ?? { ...DEFAULT_BUDDY });
  const [status, setStatus] = useState("loading");
  // Batch 4 (#21): the saved name is no longer allowed, so the default is shown in its place until a new one is saved.
  const [nameWithheld, setNameWithheld] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const latest = useRef(buddy);
  latest.current = buddy;
  // The last record the server confirmed (null until one arrives), and a count of saves, so a read that a save has overtaken is not
  // applied.
  const confirmed = useRef(null);
  const saveSeq = useRef(0);
  // This client's buddy writes go out one at a time. `sending` is the change on its way to the server; `queued` collects every change
  // made meanwhile, merged field by field so the latest choice for each field wins, and goes out when `sending` is answered. So the
  // server always receives this person's choices in the order they made them, however slowly a request travels or is processed. (Writes
  // from other devices are merged atomically by the server.) Each holds the callers waiting on it. `fallback` is what the buddy was
  // before the first save, for when no confirmed record has arrived yet.
  const writes = useRef({ sending: null, queued: null, fallback: null });

  // What to show: the confirmed record with the change being sent and the changes still queued on top, so every click shows at once.
  const showWrites = useCallback(() => {
    const { sending, queued, fallback } = writes.current;
    const base = confirmed.current ?? fallback ?? latest.current;
    setBuddy(normalizeBuddy({ ...base, ...sending?.change, ...queued?.change }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const seqAtStart = saveSeq.current;
    setStatus("loading");
    if (loadAttempt === 0) {
      confirmed.current = null;
      writes.current = { sending: null, queued: null, fallback: null };
      setBuddy(readCached(userId) ?? { ...DEFAULT_BUDDY });
    }
    api("/api/me/preferences", { cache: "no-store" })
      .then((result) => {
        if (cancelled) return;
        const saved = normalizeBuddy(result?.preferences?.buddy);
        setNameWithheld(result?.preferences?.buddyNameWithheld === true);
        // A save that started after this read carries newer data; its own answer settles the buddy.
        if (saveSeq.current === seqAtStart) {
          confirmed.current = saved;
          setBuddy(saved);
          writeCached(userId, saved);
        }
        setStatus("ready");
      })
      .catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, [userId, loadAttempt]);

  const reload = useCallback(() => setLoadAttempt((n) => n + 1), []);

  // Sends the queued change, if nothing is on its way already. When it is answered, the next queued change (if any) goes out.
  const pump = useCallback(() => {
    const state = writes.current;
    if (state.sending || !state.queued) return;
    const batch = state.queued;
    state.sending = batch;
    state.queued = null;
    api("/api/me/preferences", { method: "PATCH", body: JSON.stringify({ buddy: batch.change }) })
      .then(({ preferences }) => {
        const saved = normalizeBuddy(preferences?.buddy);
        confirmed.current = saved;
        setNameWithheld(preferences?.buddyNameWithheld === true);
        if (writes.current === state) {
          state.sending = null;
          showWrites();
          // Settled: this device's copy is written only now, so it always matches the account.
          if (!state.queued) {
            writeCached(userId, saved);
            setStatus("ready");
          }
        }
        for (const waiter of batch.waiters) waiter.resolve(saved);
      }, (error) => {
        // A failed change is dropped: the buddy shows the last confirmed record, with any changes made since still on top (they are
        // sent next), and the callers that made it get the error to show.
        if (writes.current === state) {
          state.sending = null;
          showWrites();
        }
        for (const waiter of batch.waiters) waiter.reject(error);
      })
      .finally(() => { if (writes.current === state) pump(); });
  }, [showWrites, userId]);

  // Applies a change at once and saves only that change to the account, after any of this client's saves already on their way.
  // Resolves with the saved record; if that save fails, the buddy goes back to the last confirmed record (keeping later changes) and the
  // error is thrown for the caller to show.
  const saveBuddy = useCallback((change) => new Promise((resolve, reject) => {
    saveSeq.current += 1;
    const state = writes.current;
    if (!state.sending && !state.queued && !confirmed.current) state.fallback = latest.current;
    state.queued = {
      change: { ...state.queued?.change, ...change },
      waiters: [...(state.queued?.waiters ?? []), { resolve, reject }],
    };
    showWrites();
    pump();
  }), [pump, showWrites]);

  const [tucked, setTuckedState] = useState(() => readTucked(userId));
  useEffect(() => { setTuckedState(readTucked(userId)); }, [userId]);
  const setTucked = useCallback((next) => {
    setTuckedState(next);
    try { if (next) localStorage.setItem(tuckKey(userId), "1"); else localStorage.removeItem(tuckKey(userId)); } catch { /* this device only */ }
  }, [userId]);
  // The companion chat (BuddyCompanion.jsx) is opened from the corner buddy or the home buddy; one panel for the whole workspace.
  const [companionOpen, setCompanionOpen] = useState(false);
  const openCompanion = useCallback(() => { setTucked(false); setCompanionOpen(true); }, [setTucked]);
  const closeCompanion = useCallback(() => setCompanionOpen(false), []);

  const value = useMemo(() => ({ buddy, status, synced: status !== "loading", nameWithheld, saveBuddy, reload, tucked, setTucked, companionOpen, openCompanion, closeCompanion }), [buddy, status, nameWithheld, saveBuddy, reload, tucked, setTucked, companionOpen, openCompanion, closeCompanion]);
  return <BuddyContext.Provider value={value}>{children}</BuddyContext.Provider>;
}

const FALLBACK = {
  buddy: { ...DEFAULT_BUDDY },
  status: "ready",
  synced: true,
  nameWithheld: false,
  saveBuddy: async () => { throw new Error("Sign in to change your buddy."); },
  reload: () => {},
  tucked: false,
  setTucked: () => {},
  companionOpen: false,
  openCompanion: () => {},
  closeCompanion: () => {},
};

// Outside a provider (a public page, a test) the default buddy is returned and nothing can be saved.
export function useBuddy() {
  return useContext(BuddyContext) ?? FALLBACK;
}

// The fields of `next` that differ from `base`: what an editor sends, so anything the person left alone is never written over.
export function buddyChanges(base, next) {
  const from = normalizeBuddy(base);
  const to = normalizeBuddy(next);
  return Object.fromEntries(["enabled", "name", "shape", "color"].filter((key) => from[key] !== to[key]).map((key) => [key, to[key]]));
}

// Shows the account's buddy on `surface` when the person has it on and that surface is switched on for this phase (BUDDY_SURFACES).
// Renders nothing otherwise, so it never leaves a gap. Extra props go to BuddyFigure (size, alive, onPress, label, className).
// `opensCompanion` makes pressing it open the companion chat (BuddyCompanion.jsx), as the home buddy does in Phase 2.
export function BuddySlot({ surface, wrapperClassName = "", opensCompanion = false, ...figure }) {
  const { buddy, tucked, openCompanion } = useBuddy();
  // Quick-hide tucks it away from the workspace (home included); Settings' preview and the welcome survey always show it.
  if (!buddy.enabled || !buddySurfaceActive(surface) || (tucked && (surface === "home" || surface === "workspace"))) return null;
  return (
    <div className={`buddy-slot buddy-${surface} ${wrapperClassName}`.trim()} data-buddy-surface={surface}>
      <BuddyFigure buddy={buddy} {...figure} {...(opensCompanion ? { onPress: openCompanion, "aria-haspopup": "dialog" } : {})} />
    </div>
  );
}
