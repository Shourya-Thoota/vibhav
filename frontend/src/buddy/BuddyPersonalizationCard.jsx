import { useEffect, useId, useState } from "react";
import { api } from "../api.js";
import { Segmented } from "../components/ui.jsx";
import {
  BUDDY_DETAIL_LEVELS, BUDDY_ENERGY_LEVELS, BUDDY_GOALS_MAX, BUDDY_GOAL_LENGTH, BUDDY_HUMOR_LEVELS, BUDDY_INTERESTS_MAX, BUDDY_INTEREST_LENGTH,
  BUDDY_NOTES_LENGTH, buddyProfileChanges, buddyProfileHasContent, normalizeBuddyProfile, sensitiveProfileText,
} from "./buddy-profile.js";

// Batch 4 (#20): the buddy's personalization, in Settings › Appearance under the Buddy card. Opt-in: off and empty until the person turns
// it on. Only what is on this card is kept (account_preferences.buddy_profile). With "Offer to remember things" also on, a buddy chat may
// ask whether to add something the person said (buddy-suggestions.js); only a tap on Remember saves it, and it shows up here. The chats
// themselves stay temporary and are deleted after 24 hours. Everything can be seen, edited, paused (kept, not used) or reset (deleted).
// SettingsGroup and SettingsRow are App.jsx's, passed in so this card looks like every other one.

const toList = (text) => String(text ?? "").split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
const options = (list) => list.map((item) => ({ value: item.id, label: item.label }));

export default function BuddyPersonalizationCard({ SettingsGroup, SettingsRow }) {
  const uid = useId().replace(/:/g, "");
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [interestsText, setInterestsText] = useState("");
  const [goalsText, setGoalsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [confirmingReset, setConfirmingReset] = useState(false);

  const adopt = (raw) => {
    const profile = normalizeBuddyProfile(raw);
    setSaved(profile);
    setDraft(profile);
    setInterestsText(profile.interests.join(", "));
    setGoalsText(profile.goals.join("\n"));
  };

  useEffect(() => {
    let cancelled = false;
    api("/api/me/preferences", { cache: "no-store" })
      .then(({ preferences }) => { if (!cancelled) adopt(preferences?.buddyProfile); })
      .catch(() => { if (!cancelled) { adopt(null); setError("Your buddy's personalization couldn't be loaded. Try again later."); } });
    return () => { cancelled = true; };
  }, []);

  async function send(change, done) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const { preferences } = await api("/api/me/preferences", { method: "PATCH", body: JSON.stringify({ buddyProfile: change }) });
      adopt(preferences?.buddyProfile);
      setStatus(done);
      return true;
    } catch (failure) {
      setError(failure?.message || "That couldn't be saved. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!saved || !draft) {
    return (
      <SettingsGroup title="Buddy personalization" id="buddy-personalization">
        <p className="note" role="status">Loading…</p>
      </SettingsGroup>
    );
  }

  const next = normalizeBuddyProfile({ ...draft, interests: toList(interestsText), goals: toList(goalsText) });
  const pending = buddyProfileChanges(saved, next);
  delete pending.enabled;
  const dirty = Object.keys(pending).length > 0;
  const tooMany = toList(interestsText).length > BUDDY_INTERESTS_MAX || toList(goalsText).length > BUDDY_GOALS_MAX;
  const sensitive = [...toList(interestsText), ...toList(goalsText), draft.notes].map(sensitiveProfileText).find(Boolean) || "";
  const hasContent = buddyProfileHasContent(saved);

  return (
    <SettingsGroup
      title="Buddy personalization"
      description="Optional. Tell your buddy how you like to talk and what you're into, and it'll follow along in your buddy chats."
      id="buddy-personalization"
      footer={saved.enabled ? (
        <>
          <div className="buddy-status">
            {error ? <p className="buddy-status__error" role="alert">{error}</p> : <p className="buddy-status__state" role="status">{busy ? "Saving…" : dirty ? "Unsaved changes" : status}</p>}
          </div>
          <div className="buddy-settings__actions">
            <button type="button" className="btn btn--secondary" disabled={!dirty || busy} onClick={() => adopt(saved)}>Discard changes</button>
            <button type="button" className="btn btn--primary" disabled={!dirty || busy || Boolean(sensitive) || tooMany} onClick={() => void send(pending, "Saved")}>Save preferences</button>
          </div>
        </>
      ) : error ? <div className="buddy-status"><p className="buddy-status__error" role="alert">{error}</p></div> : null}
    >
      <div className="buddy-profile__disclosure" data-testid="buddy-profile-disclosure">
        <p><strong>Off unless you turn it on.</strong> Your buddy uses only what's on this card. Buddy chats stay temporary and are deleted after 24 hours, and nothing from them is saved here unless you tap Remember.</p>
        <p>You can edit, pause or delete this at any time. Leave out anything private, like contact details or passwords.</p>
      </div>
      <SettingsRow label="Use my preferences" description={saved.enabled ? "On: your buddy follows what's below." : hasContent ? "Paused: what you wrote is kept but not used." : "Off: your buddy uses its usual style."}>
        <Segmented
          label="Use my preferences"
          value={saved.enabled ? "on" : "off"}
          disabled={busy}
          onChange={(value) => void send({ enabled: value === "on" }, value === "on" ? "Personalization on" : "Paused")}
          options={[{ value: "off", label: "Off" }, { value: "on", label: "On" }]}
        />
      </SettingsRow>

      {saved.enabled && (
        <>
          <SettingsRow label="Offer to remember things" description="When you say something like “I love chess” or “keep your replies short” in a buddy chat, your buddy asks whether to add it here.">
            <Segmented label="Offer to remember things" value={draft.suggest ? "on" : "off"} disabled={busy} onChange={(value) => setDraft({ ...draft, suggest: value === "on" })} options={[{ value: "off", label: "Don't ask" }, { value: "on", label: "Ask me" }]} />
          </SettingsRow>
          <SettingsRow label="Detail" description="How much your buddy says.">
            <Segmented label="Detail" value={draft.detail} disabled={busy} onChange={(detail) => setDraft({ ...draft, detail })} options={options(BUDDY_DETAIL_LEVELS)} />
          </SettingsRow>
          <SettingsRow label="Energy" description="How lively it is.">
            <Segmented label="Energy" value={draft.energy} disabled={busy} onChange={(energy) => setDraft({ ...draft, energy })} options={options(BUDDY_ENERGY_LEVELS)} />
          </SettingsRow>
          <SettingsRow label="Humor" description="How much it jokes around.">
            <Segmented label="Humor" value={draft.humor} disabled={busy} onChange={(humor) => setDraft({ ...draft, humor })} options={options(BUDDY_HUMOR_LEVELS)} />
          </SettingsRow>
          <SettingsRow stacked label="Interests" description={`Up to ${BUDDY_INTERESTS_MAX}, separated by commas.`} htmlFor={`${uid}-interests`}>
            <input id={`${uid}-interests`} className="input" value={interestsText} disabled={busy} maxLength={BUDDY_INTERESTS_MAX * (BUDDY_INTEREST_LENGTH + 2)} placeholder="chess, astronomy, cooking" onChange={(event) => setInterestsText(event.target.value)} />
          </SettingsRow>
          <SettingsRow stacked label="Goals" description={`Up to ${BUDDY_GOALS_MAX}, one per line.`} htmlFor={`${uid}-goals`}>
            <textarea id={`${uid}-goals`} className="input" rows={3} value={goalsText} disabled={busy} maxLength={BUDDY_GOALS_MAX * (BUDDY_GOAL_LENGTH + 1)} placeholder={"Learn Spanish\nRun a 5K"} onChange={(event) => setGoalsText(event.target.value)} />
          </SettingsRow>
          <SettingsRow stacked label="Anything else" description="A short note, like what to call you." htmlFor={`${uid}-notes`}>
            <textarea id={`${uid}-notes`} className="input" rows={2} value={draft.notes} disabled={busy} maxLength={BUDDY_NOTES_LENGTH} placeholder="Call me Sam. I like straight answers." onChange={(event) => setDraft({ ...draft, notes: event.target.value })} />
          </SettingsRow>
          {(sensitive || tooMany) && (
            <p className="note note--error" role="alert">{sensitive || `Keep it to ${BUDDY_INTERESTS_MAX} interests and ${BUDDY_GOALS_MAX} goals.`}</p>
          )}
        </>
      )}

      {(hasContent || saved.enabled) && (
        <div className="buddy-profile__reset">
          {confirmingReset ? (
            <>
              <p role="alert">Delete everything on this card and turn personalization off? This can't be undone.</p>
              <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setConfirmingReset(false)}>Cancel</button>
              <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void send(null, "Deleted").then((ok) => ok && setConfirmingReset(false))}>Delete preferences</button>
            </>
          ) : (
            <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => setConfirmingReset(true)}>Reset personalization…</button>
          )}
        </div>
      )}
    </SettingsGroup>
  );
}
