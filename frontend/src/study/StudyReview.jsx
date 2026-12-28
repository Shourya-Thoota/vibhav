import { ConfirmDialog } from "./StudyEditors.jsx";
import { useCallback, useEffect, useId, useReducer, useRef, useState } from "react";
import { Check, Undo2, X } from "lucide-react";
import { Hint, SourceNote, WorkedSteps } from "./StudyParts.jsx";
import { study } from "./study-client.js";
import { answerText, plural, reviewOrder, reviewReducer, reviewSummary, startReview, whenText } from "./review-model.js";

// A review: what is due, then a few new cards. Each is asked in the way that suits how well it is known (review-model.js), and each first
// go is saved as it is answered, so leaving part-way loses nothing. A save that fails is kept and offered again, never dropped quietly.

export default function StudyReview({ setId = null, subjectId = null, everything = false, onClose, onChanged }) {
  const [batch, setBatch] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError(""); setBatch(null);
    try {
      if (everything) {
        // Practising a whole set, due or not.
        const { entries, today, set } = await study.set(setId);
        setBatch({ key: Date.now(), today, freshLeft: 0, siblings: entries, entries: entries.map((entry) => ({ ...entry, setTitle: set.title })) });
      } else {
        const found = await study.review({ ...(setId ? { setId } : {}), ...(subjectId ? { subjectId } : {}) });
        setBatch({ key: Date.now(), today: found.today, freshLeft: found.freshLeft, siblings: [...found.due, ...found.fresh], entries: reviewOrder(found) });
      }
    } catch (failure) { setError(failure?.message || "Your cards couldn't be loaded."); }
  }, [everything, setId, subjectId]);
  useEffect(() => { void load(); }, [load]);

  if (error) return <div className="stl-note stl-note--error" role="alert"><p>{error}</p><div className="stl-actions"><button type="button" className="btn btn--secondary" onClick={() => void load()}>Try again</button><button type="button" className="btn btn--quiet" onClick={onClose}>Back to the library</button></div></div>;
  if (!batch) return <p className="stl-note" role="status">Getting your cards…</p>;
  if (!batch.entries.length) return <div className="stl-note"><p>Nothing is due right now, and there are no new cards here.</p><button type="button" className="btn btn--secondary" onClick={onClose}>Back to the library</button></div>;
  return <Session key={batch.key} batch={batch} onAgain={load} onClose={onClose} onChanged={onChanged} />;
}

function Session({ batch, onAgain, onClose, onChanged }) {
  const uid = useId();
  const [state, dispatch] = useReducer(reviewReducer, null, () => startReview(batch.entries, batch.siblings));
  const [unsaved, setUnsaved] = useState([]);
  const [saving, setSaving] = useState(0);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const pending = saving > 0 || unsaved.length > 0;
  useEffect(() => {
    if (!pending) return;
    const warn = event => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);
  const [nextDue, setNextDue] = useState({});
  const [lastSaved, setLastSaved] = useState(null);
  const [taken, setTaken] = useState({});
  const heading = useRef(null);
  const turn = state.turns[state.position];

  const save = useCallback(async (event) => {
    setSaving((count) => count + 1);
    try {
      const { entry } = await study.answer(event);
      setNextDue((current) => ({ ...current, [entry.id]: entry.progress?.dueOn ?? null }));
      setUnsaved((current) => current.filter((item) => item.clientEventId !== event.clientEventId));
      onChanged?.();
      return true;
    } catch {
      setUnsaved((current) => (current.some((item) => item.clientEventId === event.clientEventId) ? current : [...current, event]));
      return false;
    } finally { setSaving((count) => count - 1); }
  }, [onChanged]);

  // Saved when the learner moves on, once the mark is final; a second go in the same session is practice and is not saved.
  const eventOf = (now) => ({ clientEventId: crypto.randomUUID(), entryId: now.turns[now.position].entry.id, mode: now.turns[now.position].exercise.mode, correct: now.correct, hinted: now.hinted, selfMarked: now.selfMarked });
  const commit = (now) => {
    if (now.phase !== "answered" || now.turns[now.position].again) { setLastSaved(null); return; }
    const event = eventOf(now);
    setLastSaved({ event, prompt: now.turns[now.position].entry.prompt });
    return save(event);
  };
  const next = () => { commit(state); dispatch({ type: "next" }); };
  const mark = (correct) => { const marked = reviewReducer(state, { type: "mark", correct }); commit(marked); dispatch({ type: "mark", correct }); dispatch({ type: "next" }); };
  // Closing the page on an answered card keeps that answer too.
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => () => { const now = latest.current; if (!now.finished && now.phase === "answered" && !now.turns[now.position].again) void study.answer(eventOf(now)).then(() => onChanged?.()).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- on leaving only

  async function undo() {
    const { event } = lastSaved;
    setLastSaved(null);
    try {
      await study.undoAnswer(event.clientEventId);
      setTaken((current) => ({ ...current, [event.entryId]: true }));
      setNextDue(({ [event.entryId]: _gone, ...rest }) => rest);
      onChanged?.();
    } catch { setLastSaved({ event, prompt: "", failed: true }); }
  }

  const moved = useRef(false);
  useEffect(() => { if (moved.current) heading.current?.focus({ preventScroll: true }); moved.current = true; }, [state.position, state.finished]);

  const leave = async () => {
    if (unsaved.length) { setConfirmLeave(true); return; }
    if (!state.finished && state.phase === "answered" && !turn.again) {
      // Finalise once. A failed save stays on screen with its original event ID.
      const saved = commit(state);
      dispatch({ type: "next" });
      if (!await saved) return;
    }
    onClose();
  };
  const problems = <>
    {confirmLeave && <ConfirmDialog title="Leave without saving?" action="Leave without saving" onSave={onClose} onClose={() => setConfirmLeave(false)}>
      <p>You won't be able to retry these unsaved answers after leaving. Cancel to try saving again.</p>
    </ConfirmDialog>}
    {saving > 0 && <p role="status">Saving answers…</p>}
    {unsaved.length > 0 && (
    <div className="stl-note stl-note--error" role="alert">
      <p>{plural(unsaved.length, "answer")} couldn't be saved.</p>
      <button type="button" className="btn btn--secondary" disabled={saving > 0} onClick={() => { for (const event of unsaved) void save(event); }}>{saving > 0 ? "Saving…" : "Save again"}</button>
    </div>
  )}
  </>;

  if (state.finished) {
    const summary = reviewSummary(state.results.filter((result) => !taken[result.entry.id]));
    const counts = {};
    for (const day of Object.values(nextDue)) if (day) counts[day] = (counts[day] ?? 0) + 1;
    const days = Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1));
    return (
      <section className="stl-session" aria-labelledby={`${uid}-done`}>
        <h2 id={`${uid}-done`} ref={heading} tabIndex={-1}>{plural(summary.answered, "card")} reviewed</h2>
        <ul className="stl-tally">
          <li><strong>{summary.unaided}</strong> right</li>
          {summary.hinted > 0 && <li><strong>{summary.hinted}</strong> right with a hint</li>}
          <li><strong>{summary.missed.length}</strong> missed</li>
        </ul>
        {problems}
        {summary.missed.length > 0 && <div><h3>Worth another look</h3><ul className="stl-missed">{summary.missed.map((entry) => <li key={entry.id}><strong>{entry.prompt}</strong><span>{answerText(entry)}</span></li>)}</ul></div>}
        {days.length > 0 && <p>Coming back: {days.map(([day, count]) => `${count} ${whenText(day, batch.today)}`).join(", ")}.</p>}
        <div className="stl-actions">
          <button type="button" className="btn btn--primary" disabled={saving > 0} onClick={leave}>Done</button>
          {batch.freshLeft > 0 && <button type="button" className="btn btn--secondary" disabled={pending} onClick={() => void onAgain()}>More new cards ({batch.freshLeft} left)</button>}
        </div>
      </section>
    );
  }

  const { entry, exercise } = turn;
  const answered = state.phase === "answered";
  return (
    <section className="stl-session" aria-labelledby={`${uid}-question`}>
      <div className="stl-session__bar">
        <span>{turn.again ? "Once more, for practice" : `${state.position + 1} of ${batch.entries.length}`} · {entry.setTitle}</span>
        <button type="button" className="btn btn--quiet" disabled={saving > 0} onClick={leave}>Stop here</button>
      </div>
      <div className="stl-progress" role="progressbar" aria-label="Progress through this review" aria-valuemin={0} aria-valuemax={state.turns.length} aria-valuenow={state.position}><span style={{ transform: `scaleX(${state.position / state.turns.length})` }} /></div>
      {problems}
      <div className="stl-card">
        <h2 id={`${uid}-question`} ref={heading} tabIndex={-1}>{entry.prompt}</h2>
        {exercise.mode === "choose" && (
          <div className="quiz__options" role="group" aria-label="Answers">
            {exercise.options.map((option, index) => {
              const result = !answered ? undefined : index === exercise.answer ? "correct" : index === state.given ? "incorrect" : "other";
              return (
                <button key={index} type="button" className="quiz__option" data-result={result} aria-pressed={state.given === index} disabled={answered} onClick={() => dispatch({ type: "choose", option: index })}>
                  <span className="quiz__letter" aria-hidden="true">{String.fromCharCode(65 + index)}</span>
                  <span className="quiz__option-text">{option}</span>
                  {result === "correct" && <Check className="quiz__mark" size={17} strokeWidth={2.4} aria-label="Correct answer" />}
                  {result === "incorrect" && <X className="quiz__mark" size={17} strokeWidth={2.4} aria-label="Your answer, incorrect" />}
                </button>
              );
            })}
          </div>
        )}
        {exercise.mode === "type" && !answered && <Typed key={state.position} onAnswer={(text) => dispatch({ type: "type", text })} onGiveUp={() => dispatch({ type: "reveal" })} />}
        {exercise.mode === "recall" && state.phase === "ask" && <div className="stl-recall"><p>Say the answer to yourself first, then look.</p><button type="button" className="btn btn--primary" onClick={() => dispatch({ type: "reveal" })}>Show the answer</button></div>}
        {state.phase === "ask" && <Hint text={entry.hint} shown={state.hinted} onShow={() => dispatch({ type: "hint" })} />}
        {state.phase === "reveal" && (
          <div className="stl-answer" role="status">
            <p className="stl-answer__text">{answerText(entry)}</p>
            <Why entry={entry} />
            <div className="stl-actions"><button type="button" className="btn btn--secondary" onClick={() => mark(false)}>I missed it</button><button type="button" className="btn btn--primary" onClick={() => mark(true)}>I knew it</button></div>
          </div>
        )}
        {answered && (
          <div className="stl-answer" role="status" data-correct={state.correct || undefined}>
            <p className="stl-answer__verdict">{state.correct ? (state.selfMarked ? "Counted as right." : state.hinted ? "Right, with a hint." : "Right.") : state.given?.grade === "close" ? "Close." : "Not this time."}</p>
            {exercise.mode === "type" && <dl className="study-given">{state.given?.text && <><dt>You said</dt><dd>{state.given.text}</dd></>}<dt>Answer</dt><dd>{answerText(entry)}</dd></dl>}
            {exercise.mode === "choose" && !state.correct && <p>The answer is <strong>{answerText(entry)}</strong>.</p>}
            <Why entry={entry} />
            <div className="stl-actions">
              <button type="button" className="btn btn--primary" onClick={next}>Next</button>
              {exercise.mode === "type" && state.given?.text && (!state.correct || state.selfMarked) && <button type="button" className="btn btn--quiet" onClick={() => dispatch({ type: "mark", correct: !state.correct })}>{state.correct ? "Count it as wrong after all" : "I meant the same: count it as right"}</button>}
            </div>
          </div>
        )}
      </div>
      <div className="stl-session__foot">
        {lastSaved && !unsaved.some((event) => event.clientEventId === lastSaved.event.clientEventId) && state.phase === "ask" && (
          <button type="button" className="btn btn--quiet" disabled={saving > 0} onClick={() => void undo()}><Undo2 size={15} aria-hidden="true" /> {lastSaved.failed ? "That couldn't be undone. Try again" : "Undo the last answer"}</button>
        )}
      </div>
    </section>
  );
}

function Why({ entry }) {
  return <>{entry.explanation && <p>{entry.explanation}</p>}<WorkedSteps steps={entry.steps} /><SourceNote source={entry.source} /></>;
}

function Typed({ onAnswer, onGiveUp }) {
  const id = useId();
  const [text, setText] = useState("");
  return (
    <form className="study-answer" onSubmit={(event) => { event.preventDefault(); if (text.trim()) onAnswer(text.trim()); }}>
      <label htmlFor={id}>Your answer</label>
      <input id={id} value={text} maxLength={300} autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(event) => setText(event.target.value)} />
      <div className="stl-actions"><button type="submit" className="btn btn--primary" disabled={!text.trim()}>Check</button><button type="button" className="btn btn--quiet" onClick={onGiveUp}>I don't know</button></div>
    </form>
  );
}
