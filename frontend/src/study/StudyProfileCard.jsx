import { useEffect, useId, useState } from "react";
import { Segmented } from "../components/ui.jsx";
import { study } from "./study-client.js";
import { EXPLANATIONS, FEEDBACK, GOALS_LENGTH, KNOWLEDGE_LENGTH, PACES, normalizeStudyProfile } from "./study-profile.js";

// "How you like to learn" (roadmap 27): the whole learning profile, to see, correct, turn off or delete. It says exactly what is kept and
// what the feedback counts are, because those counts are the only thing here the person did not type or pick.

const choices = (list) => [{ value: "none", label: "No preference" }, ...list.map((item) => ({ value: item.id, label: item.label }))];

export default function StudyProfileCard({ initial, onChanged }) {
  const uid = useId();
  const [saved, setSaved] = useState(() => normalizeStudyProfile(initial?.profile));
  const [suggestions, setSuggestions] = useState(initial?.suggestions ?? []);
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { const profile = normalizeStudyProfile(initial?.profile); setSaved(profile); setDraft(profile); setSuggestions(initial?.suggestions ?? []); }, [initial]);

  async function run(work, done, submitted = {}) {
    setBusy(true); setError(""); setStatus("");
    try {
      const result = await work();
      const profile = normalizeStudyProfile(result.profile);
      setSaved(profile);
      setDraft((previous) => {
        if (!profile.enabled) return profile;
        // A pace change or feedback reset should not discard unfinished text.
        const next = { ...profile };
        for (const field of ["goals", "knowledge"]) {
          if (previous[field] !== draft[field] || (!(field in submitted) && previous[field] !== saved[field])) next[field] = previous[field];
        }
        return next;
      });
      setSuggestions(result.suggestions ?? []); setStatus(done);
      onChanged?.(result);
    } catch (failure) { setError(failure?.message || "That couldn't be saved. Try again."); } finally { setBusy(false); }
  }
  const change = (values, done = "Saved") => run(() => study.changeProfile(values), done, values);
  const edited = Object.fromEntries(["goals", "knowledge"].filter((key) => draft[key].trim() !== saved[key]).map((key) => [key, draft[key]]));
  const dirty = Object.keys(edited).length > 0;
  const taps = FEEDBACK.filter((item) => saved.feedback[item.id] > 0);
  const kept = saved.enabled || saved.goals || saved.knowledge || saved.pace || saved.explanations || taps.length > 0;

  return (
    <section className="stl-section" aria-labelledby={`${uid}-title`} id="learning-profile">
      <div className="stl-section__head">
        <h2 id={`${uid}-title`}>How you like to learn</h2>
        <Segmented label="Use my learning profile" value={saved.enabled ? "on" : "off"} disabled={busy} onChange={(value) => void change({ enabled: value === "on" }, value === "on" ? "On" : "Off")} options={[{ value: "off", label: "Off" }, { value: "on", label: "On" }]} />
      </div>
      <p className="stl-lede">{saved.enabled ? "Study follows what's here. Temporary sessions and Chat never see it." : kept ? "Off: what's here is kept, but not used or added to." : "Optional. Tell Study your goals and how you like things explained, and it teaches that way."}</p>
      {saved.enabled && (
        <>
          {suggestions.map((item) => (
            <div className="stl-suggest" key={item.id}>
              <p><strong>{item.suggestion}</strong> You tapped “{FEEDBACK.find((entry) => entry.id === item.id)?.label}” {item.count} times.</p>
              <div className="stl-actions"><button type="button" className="btn btn--secondary" disabled={busy} onClick={() => void change({ [item.field]: item.value, clearFeedback: [item.id] })}>Yes</button><button type="button" className="btn btn--quiet" disabled={busy} onClick={() => void change({ clearFeedback: [item.id] }, "Okay, nothing changed")}>No thanks</button></div>
            </div>
          ))}
          <form className="stl-form" onSubmit={(event) => { event.preventDefault(); if (dirty) void change(edited); }}>
            <label htmlFor={`${uid}-goals`}>What you're working towards</label>
            <textarea id={`${uid}-goals`} rows={2} maxLength={GOALS_LENGTH} value={draft.goals} placeholder="Pass the unit test on cells in January" onChange={(event) => setDraft({ ...draft, goals: event.target.value })} />
            <label htmlFor={`${uid}-knowledge`}>What you know already</label>
            <textarea id={`${uid}-knowledge`} rows={2} maxLength={KNOWLEDGE_LENGTH} value={draft.knowledge} placeholder="Comfortable with atoms, new to cells" onChange={(event) => setDraft({ ...draft, knowledge: event.target.value })} />
            {dirty && <div className="stl-actions"><button type="submit" className="btn btn--primary" disabled={busy}>Save</button><button type="button" className="btn btn--quiet" onClick={() => setDraft({ ...draft, goals: saved.goals, knowledge: saved.knowledge })}>Discard</button></div>}
          </form>
          <div className="stl-choice"><span>Pace</span><Segmented label="Pace" value={saved.pace ?? "none"} disabled={busy} onChange={(value) => void change({ pace: value === "none" ? null : value })} options={choices(PACES)} /></div>
          <div className="stl-choice"><span>Explanations</span><Segmented label="Explanations" value={saved.explanations ?? "none"} disabled={busy} onChange={(value) => void change({ explanations: value === "none" ? null : value })} options={choices(EXPLANATIONS)} /></div>
          <p className="stl-small">{taps.length ? `What you've tapped under Study replies: ${taps.map((item) => `${item.label} ${saved.feedback[item.id]}`).join(", ")}. ` : "Under a Study reply you can tap “Too fast” or “Show an example”. The taps are counted here, and two of the same become a question, never a change. "}{taps.length > 0 && <button type="button" className="stl-link" disabled={busy} onClick={() => void change({ clearFeedback: "all" }, "Counts cleared")}>Clear the counts</button>}</p>
        </>
      )}
      <p className="stl-status" role={error ? "alert" : "status"} data-tone={error ? "error" : undefined}>{error || status}</p>
      {kept && (confirming ? (
        <div className="stl-confirm" role="group" aria-label="Delete the learning profile"><p>Delete everything in your learning profile and turn it off? This can't be undone.</p><div className="stl-actions"><button type="button" className="btn btn--secondary" onClick={() => setConfirming(false)}>Cancel</button><button type="button" className="btn btn--danger" disabled={busy} onClick={() => void run(() => study.deleteProfile(), "Deleted").then(() => setConfirming(false))}>Delete</button></div></div>
      ) : <button type="button" className="stl-link" onClick={() => setConfirming(true)}>Delete my learning profile</button>)}
    </section>
  );
}
