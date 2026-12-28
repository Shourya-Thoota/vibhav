import { useEffect, useId, useReducer, useRef, useState } from "react";
import { Check, MessageCircleQuestion, RotateCcw, X } from "lucide-react";
import { answeredRight, explainMessage, initialQuiz, leftOutNote, quizReducer, quizResult, quizScore, scoreMessage } from "../study-widgets.js";
import { gradeTyped } from "../study/grade.js";
import { widgetEntries } from "../study/review-model.js";
import StudyExam from "../study/StudyExam.jsx";
import { Hint, SaveToLibrary, SourceNote, WorkedSteps, useCheckedSources } from "../study/StudyParts.jsx";
import "../study-widgets.css";

// A quiz from a ```quiz block (study-widgets.js), one question at a time.
// The layout never moves: a counter line, then one 320px card (the question,
// its options and feedback, scrolling inside) or the score card in its place.
// The first choice is final: the right answer turns green with a check, a
// wrong choice turns red with a cross, and the explanation appears; the card
// scrolls to it, since four options already fill the card. After a
// wrong answer, "Ask VibhavGPT to explain" sends a follow-up into the chat
// (`onAsk`); the quiz keeps its place while the reply comes in.
// A question without choices is typed (study/grade.js marks it, and the
// learner can count a near miss as right). A question can offer a hint first,
// and a worked solution and the words it came from afterwards. A practice
// exam (`quiz.exam`) keeps all of that until the end (study/StudyExam.jsx).
// When the quiz is finished, `onResult` hears the score and the missed
// questions, once per attempt.
export default function InteractiveQuiz(props) {
  return props.quiz.exam ? <PracticeExam {...props} /> : <Quiz {...props} />;
}

function PracticeExam({ quiz, onAsk = null, onResult = null }) {
  const questions = useCheckedSources(quiz.questions);
  return (
    <section className="study-widget-container study-widget interactive-quiz quiz" aria-label={quiz.title || "Practice exam"}>
      <header className="study-widget__head">
        <div className="study-widget__top"><span className="study-widget__eyebrow">Practice exam</span><SaveToLibrary widget={quiz} /></div>
        {quiz.title && <h3 className="study-widget__title">{quiz.title}</h3>}
      </header>
      <StudyExam
        entries={widgetEntries({ ...quiz, questions })}
        minutes={quiz.minutes ?? null}
        onFinish={(answers) => onResult?.(quizResult(quiz, answers))}
        onAsk={onAsk ? (index, given) => onAsk(explainMessage(quiz.questions[index], given)) : null}
      />
      {quiz.leftOut > 0 && <p className="study-widget__note">{leftOutNote(quiz.leftOut, "question")}</p>}
    </section>
  );
}

function Quiz({ quiz, onAsk = null, onResult = null }) {
  const { title } = quiz;
  const questions = useCheckedSources(quiz.questions);
  const [state, dispatch] = useReducer(quizReducer, undefined, initialQuiz);
  const reported = useRef(false);
  useEffect(() => {
    if (!state.finished) { reported.current = false; return; }
    if (reported.current || !onResult) return;
    reported.current = true;
    onResult(quizResult(quiz, state.answers, state.hints));
  }, [state, quiz, onResult]);
  const [asked, setAsked] = useState({});
  const total = questions.length;
  const item = questions[state.position];
  const chosen = state.answers[state.position];
  const answered = chosen !== undefined;
  // Only the card scrolls, never the conversation around it: to the feedback (its start, when it is taller than the card) once the question is
  // answered, and back to the top for the next question.
  const card = useRef(null);
  useEffect(() => {
    const box = card.current;
    if (!box) return;
    const feedback = box.querySelector(".quiz__feedback");
    if (!feedback) { box.scrollTop = 0; return; }
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo?.({ top: box.scrollTop + feedback.getBoundingClientRect().top - box.getBoundingClientRect().top, behavior: still ? "auto" : "smooth" });
  }, [state.position, answered]);
  const score = quizScore(questions, state.answers);
  const done = state.finished ? total : state.position + (answered ? 1 : 0);

  return (
    <section className="study-widget-container study-widget interactive-quiz quiz" aria-label={title || "Quiz"}>
      <header className="study-widget__head">
        <div className="study-widget__top"><span className="study-widget__eyebrow">Quiz</span><SaveToLibrary widget={quiz} /></div>
        {title && <h3 className="study-widget__title">{title}</h3>}
        <div className="study-widget__progress" role="progressbar" aria-label="Progress through the quiz" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
          <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
        </div>
      </header>

      <div className="study-widget__body">
        <p className="study-widget__counter" aria-live="polite">{state.finished ? "Quiz complete" : `Question ${state.position + 1} of ${total}`}</p>
        {state.finished ? (
          <div className="study-widget__summary quiz-summary" role="status">
            <p className="study-widget__summary-title">{scoreMessage(score, total)}</p>
            <ol className="quiz__review">
              {questions.map((question, index) => (
                <li key={index} data-correct={answeredRight(question, state.answers[index]) || undefined}>
                  {answeredRight(question, state.answers[index]) ? <Check size={14} strokeWidth={2.4} aria-label="Correct" /> : <X size={14} strokeWidth={2.4} aria-label="Incorrect" />}
                  <span>{question.question}</span>
                </li>
              ))}
            </ol>
            <div className="study-widget__actions">
              <button type="button" className="btn btn--primary" onClick={() => { setAsked({}); dispatch({ type: "retake" }); }}><RotateCcw size={15} /> Retake quiz</button>
            </div>
          </div>
        ) : (
          <div className="quiz__card" ref={card}>
            <p className="quiz__question">{item.question}</p>
            {item.written && <TypedAnswer key={state.position} given={chosen} onAnswer={(typed) => dispatch({ type: "choose", option: { typed, correct: gradeTyped(typed, item.answer, item.accept) === "exact" } })} />}
            {!item.written && <div className="quiz__options" role="group" aria-label="Answers">
              {item.options.map((option, index) => {
                const result = !answered ? undefined : index === item.answer ? "correct" : index === chosen ? "incorrect" : "other";
                return (
                  <button
                    key={index}
                    type="button"
                    className="quiz__option"
                    data-result={result}
                    aria-pressed={chosen === index}
                    disabled={answered}
                    onClick={() => dispatch({ type: "choose", option: index })}
                  >
                    <span className="quiz__letter" aria-hidden="true">{String.fromCharCode(65 + index)}</span>
                    <span className="quiz__option-text">{option}</span>
                    {result === "correct" && <Check className="quiz__mark" size={17} strokeWidth={2.4} aria-label="Correct answer" />}
                    {result === "incorrect" && <X className="quiz__mark" size={17} strokeWidth={2.4} aria-label="Your answer, incorrect" />}
                  </button>
                );
              })}
            </div>}
            {!answered && item.hint && <div className="quiz__hint"><Hint text={item.hint} shown={Boolean(state.hints[state.position])} onShow={() => dispatch({ type: "hint" })} /></div>}
            {answered && (
              <QuizFeedback
                item={item}
                chosen={chosen}
                last={state.position >= total - 1}
                asked={Boolean(asked[state.position])}
                onAsk={onAsk}
                onAsked={() => setAsked((current) => ({ ...current, [state.position]: true }))}
                onAccept={(correct) => dispatch({ type: "accept", correct })}
                onNext={() => dispatch({ type: "next", count: total })}
              />
            )}
          </div>
        )}
        {quiz.leftOut > 0 && <p className="study-widget__note">{leftOutNote(quiz.leftOut, "question")}</p>}
      </div>
    </section>
  );
}

// The box for an answer in the learner's own words. Enter or "Check" marks it; "I don't know" shows the answer and counts as missed.
function TypedAnswer({ given, onAnswer }) {
  const id = useId();
  const [text, setText] = useState("");
  const answered = given !== undefined;
  return (
    <form className="study-answer" onSubmit={(event) => { event.preventDefault(); if (!answered && text.trim()) onAnswer(text.trim()); }}>
      <label htmlFor={id}>Your answer</label>
      <input id={id} value={answered ? given.typed || "No answer" : text} readOnly={answered} maxLength={300} autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(event) => setText(event.target.value)} />
      {!answered && <div className="quiz__feedback-actions"><button type="submit" className="btn btn--primary" disabled={!text.trim()}>Check</button><button type="button" className="btn btn--quiet" onClick={() => onAnswer("")}>I don't know</button></div>}
    </form>
  );
}

// The panel under an answered question. After a wrong answer, and where the
// reply can be continued (onAsk), it offers "Ask VibhavGPT to explain", which
// sends explainMessage() once.
export function QuizFeedback({ item, chosen, last, asked = false, onAsk = null, onAsked = () => {}, onAccept = null, onNext }) {
  const wrong = !answeredRight(item, chosen);
  const verdict = !wrong ? (chosen?.selfMarked ? "Counted as right." : "Correct!") : item.written ? `Not quite. The answer is ${item.answer}.` : `Not quite. The answer is ${String.fromCharCode(65 + item.answer)}.`;
  return (
    <div className="quiz__feedback" role="status" data-correct={!wrong || undefined}>
      <p className="quiz__verdict">{verdict}</p>
      {item.explanation && <p className="quiz__explanation">{item.explanation}</p>}
      <WorkedSteps steps={item.steps} />
      <SourceNote source={item.source} />
      {item.written && chosen.typed && onAccept && (wrong || chosen.selfMarked) && (
        <button type="button" className="btn btn--quiet" onClick={() => onAccept(wrong)}>{wrong ? "I meant the same: count it as right" : "Count it as wrong after all"}</button>
      )}
      <div className="quiz__feedback-actions">
        {wrong && onAsk && (
          <button
            type="button"
            className="btn btn--secondary quiz__ask"
            disabled={asked}
            onClick={() => { if (asked) return; onAsked(); onAsk(explainMessage(item, chosen)); }}
          >
            <MessageCircleQuestion size={16} /> {asked ? "Asked VibhavOS" : "Ask VibhavOS to explain"}
          </button>
        )}
        <button type="button" className="btn btn--primary" onClick={onNext}>{last ? "See your score" : "Next question"}</button>
      </div>
    </div>
  );
}
