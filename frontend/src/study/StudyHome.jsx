import { useEffect, useId, useState } from "react";
import { BookOpen, History, Layers } from "lucide-react";
import { FEEDBACK } from "./study-profile.js";
import { useStudySnapshot } from "./useStudySnapshot.js";
import { study } from "./study-client.js";
import { evidence, plural, suggestions } from "./review-model.js";
import "./study-library.css";

// "Keep going", under the Study home's tools (roadmap 26): what is due, the last session, and one suggestion with its reason. Someone new
// sees a single line about the library instead. It loads by itself and stays out of the way: if it can't load, Study is as it was.
export default function StudyHome({ onOpenLibrary, onOpenSession }) {
  const uid = useId();
  const { data: library } = useStudySnapshot(study.library, "Your Study library couldn't be loaded.");
  if (!library) return null;
  const cards = library.sets.filter((set) => set.kind !== "note");
  const due = cards.reduce((total, set) => total + set.due, 0);
  const fresh = cards.reduce((total, set) => total + set.fresh, 0);
  const [next] = suggestions(library, 1).filter((item) => item.kind !== "file");
  const { lastSession } = library;
  if (!library.sets.length && !lastSession) return <p className="stl-start"><button type="button" className="stl-link" onClick={() => onOpenLibrary("")}>Study library</button> keeps the cards, tests and notes you save, and brings them back for review.</p>;
  return (
    <section className="stl-keep" aria-labelledby={`${uid}-title`}>
      <h2 id={`${uid}-title`}>Keep going</h2>
      <ul>
        {(due > 0 || fresh > 0) && <li><button type="button" className="stl-row" onClick={() => onOpenLibrary("review")}><Layers size={18} strokeWidth={1.7} aria-hidden="true" /><span className="stl-row__text"><strong>{due ? `Review ${plural(due, "card")}` : `Start ${plural(Math.min(fresh, 10), "new card")}`}</strong><span>{due ? `Due today${fresh ? `, and ${fresh} new` : ""}` : `${fresh} waiting in your library`}</span></span></button></li>}
        {lastSession && <li><button type="button" className="stl-row" onClick={() => onOpenSession(lastSession.id)}><History size={18} strokeWidth={1.7} aria-hidden="true" /><span className="stl-row__text"><strong>{lastSession.title}</strong><span>Your last study session</span></span></button></li>}
        {next && <li><button type="button" className="stl-row" onClick={() => onOpenLibrary(next.kind === "set" ? `practise&set=${next.setId}` : `review&subject=${next.subjectId}`)}><BookOpen size={18} strokeWidth={1.7} aria-hidden="true" /><span className="stl-row__text"><strong>{next.title}</strong><span>{next.reason}</span></span></button></li>}
        <li><button type="button" className="stl-row" onClick={() => onOpenLibrary("")}><BookOpen size={18} strokeWidth={1.7} aria-hidden="true" /><span className="stl-row__text"><strong>Study library</strong><span>{library.sets.length ? librarySummary(library, cards) : "Cards, tests and notes you save"}</span></span></button></li>
      </ul>
    </section>
  );
}

function librarySummary(library, cards) {
  const weak = cards.filter((set) => evidence(set.recent).state === "weak").length;
  const notes = library.sets.length - cards.length;
  return [cards.length && plural(cards.length, "set"), notes && plural(notes, "note"), library.subjects.length && plural(library.subjects.length, "subject"), weak && `${weak} ${weak === 1 ? "needs" : "need"} work`].filter(Boolean).join(" · ");
}


export function StudyFeedback({ onSuggest }) {
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState("");
  useEffect(() => {
    let cancelled = false;
    study.profile().then(({ profile }) => {
      if (!cancelled) setEnabled(Boolean(profile?.enabled));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  if (!enabled) return null;
  async function giveFeedback(signal, prompt) {
    setState("pending");
    try {
      const { counted } = await study.feedback(signal);
      if (!counted) setEnabled(false);
      else { setState("saved"); onSuggest(prompt); }
    } catch { setState("error"); }
  }
  return (
    <div className="stl-feedback">
      {state !== "saved" && <details>
        <summary>How was this explanation?</summary>
        <div className="stl-actions">
          {FEEDBACK.map(({ id, label, asks }) => <button key={id} type="button" className="btn btn--secondary" disabled={state === "pending"} onClick={() => giveFeedback(id, asks)}>{label}</button>)}
        </div>
      </details>}
      <span role="status">{state === "saved" ? "Feedback saved to your learning profile." : state === "error" ? "Couldn’t save feedback. Try again." : ""}</span>
    </div>
  );
}
