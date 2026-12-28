import { loadExamDraft, storeExamDraft } from "./exam-drafts.js";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, CircleHelp, Clock, MessageCircleQuestion, Minus, X } from "lucide-react";
import { Select } from "../components/ui.jsx";
import { SourceNote, WorkedSteps } from "./StudyParts.jsx";
import { answerText, clock, examMode, examScore, markExam, plural } from "./review-model.js";
import "./study-exam.css";

// A practice exam: every question can be answered in any order and changed until it is handed in, with no hints or feedback on the way.
// Then the score, and for each question what was given, the right answer, why, the worked solution and where it came from.
//
// Marking is honest about its limits: choices and short answers are marked by their words, and a short answer marked wrong can be counted
// as right by the learner; a longer answer is never marked here, only shown beside the expected one for the learner to judge.
//
// The time limit is a guide. When it runs out the exam says so and carries on, so nobody loses work to a clock; the result says how long
// it took. The exam survives a reload of the tab (`storageKey`), and nothing about it is kept after it is finished.

const LIMITS = [null, 5, 10, 15, 20, 30, 45, 60, 90, 120];

export default function StudyExam({ entries, minutes = null, storageKey = null, onFinish = () => {}, onMark = null, markingDisabled = false, onAsk = null, onLeave = null, footer = null }) {
  const uid = useId();
  const saved = useMemo(() => loadExamDraft(storageKey, entries), []); // eslint-disable-line react-hooks/exhaustive-deps -- read once
  const [stage, setStage] = useState(saved ? "running" : "ready"); // ready | running | check | done
  const [limit, setLimit] = useState(saved ? saved.limit : minutes);
  const [answers, setAnswers] = useState(saved?.answers ?? {});
  const [position, setPosition] = useState(saved?.position ?? 0);
  const [startedAt, setStartedAt] = useState(saved?.startedAt ?? 0);
  const [now, setNow] = useState(() => Date.now());
  const [took, setTook] = useState(0);
  const [marks, setMarks] = useState({});
  const [asked, setAsked] = useState({});
  const heading = useRef(null);
  const total = entries.length;
  const [draftFailed, setDraftFailed] = useState(false);

  useEffect(() => {
    if (stage !== "running" && stage !== "check") return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [stage]);
  useEffect(() => {
    if (stage !== "running" && stage !== "check") return;
    setDraftFailed(!storeExamDraft(storageKey, { count: total, entryIds: entries.map(entry => entry.id), limit, answers, position, startedAt }));
  }, [stage, storageKey, entries, total, limit, answers, position, startedAt]);
  // Each question, and the result, starts with its heading, for the keyboard and for a screen reader.
  const moved = useRef(false);
  useEffect(() => { if (moved.current) heading.current?.focus({ preventScroll: stage === "running" }); moved.current = true; }, [stage, position]);

  const options = [...new Set([...LIMITS, minutes])].sort((a, b) => (a ?? 0) - (b ?? 0)).map((value) => ({ value: value === null ? "none" : String(value), label: value === null ? "No time limit" : `${value} minutes` }));

  if (stage === "ready") {
    const long = entries.filter((entry) => examMode(entry) === "write").length;
    return (
      <div className="study-exam study-exam--ready">
        <p><strong>{plural(total, "question")}.</strong> Answers and explanations come at the end, and there are no hints.{long > 0 && ` You'll mark ${long === total ? "them" : `${long} of them`} yourself, because longer answers can't be marked fairly by their words.`}</p>
        <div className="study-exam__limit"><span id={`${uid}-limit`}>Time limit</span><Select label="Time limit" value={limit === null ? "none" : String(limit)} onChange={(value) => setLimit(value === "none" ? null : Number(value))} options={options} /></div>
        <p className="study-exam__small">When the time is up you're told, and you can carry on.</p>
        <button type="button" className="btn btn--primary" onClick={() => { const at = Date.now(); setStartedAt(at); setNow(at); setStage("running"); }}>Start the exam</button>
      </div>
    );
  }

  const elapsed = Math.max(0, (now - startedAt) / 1000);
  const left = limit === null ? null : limit * 60 - elapsed;
  const given = (index) => answers[index] !== undefined && String(answers[index]).trim() !== "";
  const blank = entries.filter((_, index) => !given(index)).length;

  if (stage === "done") {
    const score = examScore(entries, answers, marks);
    const mark = (index, correct) => { setMarks((current) => ({ ...current, [index]: correct })); onMark?.(index, { given: answers[index], correct, selfMarked: true }); };
    return (
      <div className="study-exam study-exam--done">
        <h4 ref={heading} tabIndex={-1}>{score.waiting ? `${score.right} right so far, ${score.waiting} to mark yourself` : `${score.right} of ${score.total} right`}</h4>
        <p>{[score.wrong && `${score.wrong} wrong`, score.blank && `${score.blank} not answered`, `took ${clock(took)}${limit !== null && took > limit * 60 ? `, ${clock(took - limit * 60)} over the ${limit} minutes` : ""}`].filter(Boolean).join(" · ")}</p>
        <ol className="study-exam__results">
          {entries.map((entry, index) => {
            const { state } = markExam(entry, answers[index]);
            const own = marks[index];
            const shown = state === "blank" ? "blank" : own === undefined ? state : own ? "right" : "wrong";
            const typed = examMode(entry) !== "choose" && state !== "blank";
            return (
              <li key={index} data-state={shown}>
                <p className="study-exam__verdict">
                  {shown === "right" ? <Check size={15} strokeWidth={2.4} aria-hidden="true" /> : shown === "wrong" ? <X size={15} strokeWidth={2.4} aria-hidden="true" /> : shown === "blank" ? <Minus size={15} strokeWidth={2.4} aria-hidden="true" /> : <CircleHelp size={15} strokeWidth={2.2} aria-hidden="true" />}
                  {{ right: own ? "Right, by your mark" : "Right", wrong: own === false ? "Wrong, by your mark" : "Wrong", blank: "Not answered", yours: "Yours to mark" }[shown]}
                </p>
                <p className="study-exam__prompt">{entry.prompt}</p>
                <dl className="study-given">
                  {state !== "blank" && <><dt>You said</dt><dd>{entry.kind === "choice" ? entry.options[answers[index]] : answers[index]}</dd></>}
                  {!(shown === "right" && entry.kind === "choice") && <><dt>Answer</dt><dd>{answerText(entry)}</dd></>}
                </dl>
                {entry.explanation && <p>{entry.explanation}</p>}
                <WorkedSteps steps={entry.steps} />
                <SourceNote source={entry.source} />
                <div className="study-exam__actions">
                  {state === "yours" && own === undefined && <><button type="button" className="btn btn--secondary" disabled={markingDisabled} onClick={() => mark(index, true)}>I had it right</button><button type="button" className="btn btn--secondary" disabled={markingDisabled} onClick={() => mark(index, false)}>I missed it</button></>}
                  {typed && own === undefined && state === "wrong" && <button type="button" className="btn btn--quiet" disabled={markingDisabled} onClick={() => mark(index, true)}>I meant the same: count it as right</button>}
                  {typed && own !== undefined && <button type="button" className="btn btn--quiet" disabled={markingDisabled} onClick={() => mark(index, !own)}>Change to {own ? "wrong" : "right"}</button>}
                  {onAsk && shown === "wrong" && <button type="button" className="btn btn--quiet" disabled={Boolean(asked[index])} onClick={() => { setAsked((current) => ({ ...current, [index]: true })); onAsk(index, entry.kind === "choice" ? answers[index] : { typed: answers[index] }); }}><MessageCircleQuestion size={15} aria-hidden="true" /> {asked[index] ? "Asked VibhavOS" : "Ask VibhavOS to explain"}</button>}
                </div>
              </li>
            );
          })}
        </ol>
        <div className="study-exam__actions">
          <button type="button" className="btn btn--secondary" disabled={markingDisabled} onClick={() => { setAnswers({}); setMarks({}); setAsked({}); setPosition(0); setStage("ready"); }}>Take it again</button>
          {footer}
        </div>
      </div>
    );
  }

  const finish = () => {
    const seconds = (Date.now() - startedAt) / 1000;
    setTook(seconds);
    storeExamDraft(storageKey, null);
    setStage("done");
    // As the widget's own answers: a choice by its number, a typed one with how it was marked.
    onFinish(Object.fromEntries(entries.map((entry, index) => [index, entry.kind === "choice" ? answers[index] : { typed: String(answers[index] ?? "").trim(), correct: markExam(entry, answers[index]).state === "right" }]).filter(([index]) => given(index))));
  };
  const entry = entries[position];
  const mode = examMode(entry);
  const answer = (value) => setAnswers((current) => ({ ...current, [position]: value }));

  return (
    <div className="study-exam">
      {draftFailed && <p role="alert">This tab couldn't save your draft. Keep the exam open until you hand it in.</p>}
      <div className="study-exam__bar">
        <span>Question {position + 1} of {total}</span>
        <span className="study-exam__clock" data-over={left !== null && left <= 0 ? "" : undefined}><Clock size={15} strokeWidth={1.9} aria-hidden="true" /> {left === null ? clock(elapsed) : left > 0 ? `${clock(left)} left` : "Time's up"}</span>
      </div>
      {/* Said at five minutes, at one, and when time is up; the running clock itself is never read out. */}
      <p className="sr-only" role="status">{left === null ? "" : left <= 0 ? "Time's up. You can carry on." : left <= 60 ? "One minute left." : left <= 300 && limit > 5 ? "Five minutes left." : ""}</p>
      {stage === "check" ? (
        <div className="study-exam__question">
          <h4 ref={heading} tabIndex={-1}>Hand in the exam?</h4>
          <p>{blank ? `${plural(blank, "question")} ${blank === 1 ? "has" : "have"} no answer yet.` : "Every question has an answer."} You can't change your answers afterwards.</p>
          <div className="study-exam__actions"><button type="button" className="btn btn--primary" onClick={finish}>Hand in</button><button type="button" className="btn btn--secondary" onClick={() => setStage("running")}>Go back</button></div>
        </div>
      ) : (
        <div className="study-exam__question">
          <h4 ref={heading} tabIndex={-1} id={`${uid}-question`}>{entry.prompt}</h4>
          {mode === "choose" ? (
            <div className="study-exam__options" role="radiogroup" aria-labelledby={`${uid}-question`}>
              {entry.options.map((option, index) => (
                <label key={index} data-checked={answers[position] === index || undefined}>
                  <input type="radio" name={`${uid}-${position}`} checked={answers[position] === index} onChange={() => answer(index)} />
                  <span>{option}</span>
                </label>
              ))}
            </div>
          ) : (
            <div className="study-answer">
              <label htmlFor={`${uid}-answer`}>Your answer</label>
              {mode === "type"
                ? <input id={`${uid}-answer`} key={position} value={answers[position] ?? ""} maxLength={300} autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(event) => answer(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && position < total - 1) { event.preventDefault(); setPosition(position + 1); } }} />
                : <textarea id={`${uid}-answer`} key={position} value={answers[position] ?? ""} maxLength={2000} rows={4} onChange={(event) => answer(event.target.value)} />}
            </div>
          )}
          <div className="study-exam__actions">
            <button type="button" className="btn btn--secondary" disabled={position === 0} onClick={() => setPosition(position - 1)}>Previous</button>
            {position < total - 1 ? <button type="button" className="btn btn--primary" onClick={() => setPosition(position + 1)}>Next</button> : <button type="button" className="btn btn--primary" onClick={() => setStage("check")}>Finish</button>}
          </div>
        </div>
      )}
      <nav className="study-exam__map" aria-label="Questions">
        {entries.map((_, index) => <button key={index} type="button" aria-current={index === position && stage === "running" ? "true" : undefined} data-answered={given(index) || undefined} aria-label={`Question ${index + 1}, ${given(index) ? "answered" : "not answered"}`} onClick={() => { setPosition(index); setStage("running"); }}>{index + 1}</button>)}
      </nav>
      <div className="study-exam__actions study-exam__end">
        {stage === "running" && position < total - 1 && <button type="button" className="btn btn--quiet" onClick={() => setStage("check")}>Finish early</button>}
        {onLeave && <button type="button" className="btn btn--quiet" onClick={() => { storeExamDraft(storageKey, null); onLeave(); }}>Leave without handing in</button>}
      </div>
    </div>
  );
}
