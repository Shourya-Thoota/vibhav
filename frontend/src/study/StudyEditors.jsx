import { useId, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Modal, Select } from "../components/ui.jsx";

// The Study library's small dialogs: a subject, a note, a set of cards, and one card. Each saves through `onSave`, stays open with the
// reason when that fails, and never loses what was typed.

function useSaving(onSave, onClose) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = (values) => async (event) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { await onSave(values()); onClose(); } catch (failure) { setError(failure?.message || "That couldn't be saved. Try again."); setBusy(false); }
  };
  return { busy, error, submit };
}
const Foot = ({ busy, error, onClose, save = "Save", disabled = false, danger = false }) => (
  <>
    {error && <p className="stl-status" role="alert" data-tone="error">{error}</p>}
    <div className="stl-actions stl-actions--end"><button type="button" className="btn btn--secondary" onClick={onClose}>Cancel</button><button type="submit" className={danger ? "btn btn--danger" : "btn btn--primary"} disabled={busy || disabled}>{busy ? "Saving…" : save}</button></div>
  </>
);
export const subjectOptions = (subjects) => [{ value: "", label: "No subject" }, ...subjects.map((subject) => ({ value: subject.id, label: subject.name }))];
const SubjectPick = ({ subjects, value, onChange }) => (subjects.length ? <div className="stl-field"><span>Subject</span><Select label="Subject" value={value ?? ""} onChange={(id) => onChange(id || null)} options={subjectOptions(subjects)} /></div> : null);

export function SubjectDialog({ subject = null, today, limits, onSave, onClose }) {
  const uid = useId();
  const [name, setName] = useState(subject?.name ?? "");
  const [goal, setGoal] = useState(subject?.goal ?? "");
  const [targetDate, setTargetDate] = useState(subject?.targetDate ?? "");
  const { busy, error, submit } = useSaving(onSave, onClose);
  // A date already in the past is left alone unless it is changed.
  const values = () => ({ name, goal, ...(targetDate !== (subject?.targetDate ?? "") ? { targetDate: targetDate || null } : {}) });
  return (
    <Modal open onClose={onClose} title={subject ? "Edit subject" : "New subject"} onSubmit={submit(values)}>
      <div className="stl-form">
        <label htmlFor={`${uid}-name`}>Name</label>
        <input id={`${uid}-name`} value={name} maxLength={limits.nameLength} autoFocus required placeholder="Biology" onChange={(event) => setName(event.target.value)} />
        <label htmlFor={`${uid}-goal`}>Goal <span>(optional)</span></label>
        <textarea id={`${uid}-goal`} rows={2} value={goal} maxLength={limits.goalLength} placeholder="Explain photosynthesis without notes" onChange={(event) => setGoal(event.target.value)} />
        <label htmlFor={`${uid}-date`}>Date to be ready by <span>(optional)</span></label>
        <input id={`${uid}-date`} type="date" min={today} value={targetDate} onChange={(event) => setTargetDate(event.target.value)} />
        <p className="stl-small">Reviews are never planned past the day before this date.</p>
      </div>
      <Foot busy={busy} error={error} onClose={onClose} disabled={!name.trim()} />
    </Modal>
  );
}

export function NoteDialog({ note = null, subjects, subjectId = null, limits, onSave, onClose }) {
  const uid = useId();
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const [subject, setSubject] = useState(note?.subjectId ?? subjectId);
  const { busy, error, submit } = useSaving(onSave, onClose);
  return (
    <Modal open onClose={onClose} title={note ? "Edit note" : "New note"} size="lg" onSubmit={submit(() => ({ title, body, subjectId: subject }))}>
      <div className="stl-form">
        <label htmlFor={`${uid}-title`}>Title</label>
        <input id={`${uid}-title`} value={title} maxLength={limits.titleLength} autoFocus required onChange={(event) => setTitle(event.target.value)} />
        <label htmlFor={`${uid}-body`}>Note</label>
        <textarea id={`${uid}-body`} rows={10} value={body} maxLength={limits.noteLength} required onChange={(event) => setBody(event.target.value)} />
        <SubjectPick subjects={subjects} value={subject} onChange={setSubject} />
      </div>
      <Foot busy={busy} error={error} onClose={onClose} disabled={!title.trim() || !body.trim()} />
    </Modal>
  );
}

const blank = () => ({ id: crypto.randomUUID(), prompt: "", answer: "" });

export function CardsDialog({ set = null, subjects, subjectId = null, limits, onSave, onClose }) {
  const uid = useId();
  const [title, setTitle] = useState("");
  const [subject, setSubject] = useState(subjectId);
  const [cards, setCards] = useState(() => [blank(), blank(), blank()]);
  const { busy, error, submit } = useSaving(onSave, onClose);
  const filled = cards.filter((card) => card.prompt.trim() && card.answer.trim());
  const half = cards.filter((card) => Boolean(card.prompt.trim()) !== Boolean(card.answer.trim())).length;
  const edit = (id, field, value) => setCards((current) => current.map((card) => (card.id === id ? { ...card, [field]: value } : card)));
  const room = limits.entriesPerSet - (set?.count ?? 0);
  return (
    <Modal open onClose={onClose} title={set ? `Add cards to ${set.title}` : "New flashcards"} size="lg" onSubmit={submit(() => ({ title, subjectId: subject, entries: filled.map(({ prompt, answer }) => ({ kind: "card", prompt, answer })) }))}>
      <div className="stl-form">
        {!set && <><label htmlFor={`${uid}-title`}>Title</label><input id={`${uid}-title`} value={title} maxLength={limits.titleLength} autoFocus required onChange={(event) => setTitle(event.target.value)} /><SubjectPick subjects={subjects} value={subject} onChange={setSubject} /></>}
        <ol className="stl-cards">
          {cards.map((card, index) => (
            <li key={card.id}>
              <label htmlFor={`${uid}-q-${card.id}`}>Question {index + 1}</label>
              <textarea id={`${uid}-q-${card.id}`} rows={2} maxLength={limits.promptLength} value={card.prompt} onChange={(event) => edit(card.id, "prompt", event.target.value)} />
              <label htmlFor={`${uid}-a-${card.id}`}>Answer {index + 1}</label>
              <textarea id={`${uid}-a-${card.id}`} rows={2} maxLength={limits.answerLength} value={card.answer} onChange={(event) => edit(card.id, "answer", event.target.value)} />
              {cards.length > 1 && <button type="button" className="btn btn--quiet" aria-label={`Remove card ${index + 1}`} onClick={() => setCards((current) => current.filter((item) => item.id !== card.id))}><Trash2 size={15} aria-hidden="true" /> Remove</button>}
            </li>
          ))}
        </ol>
        {cards.length < room ? <button type="button" className="btn btn--secondary" onClick={() => setCards((current) => [...current, blank()])}><Plus size={16} aria-hidden="true" /> Another card</button> : <p className="stl-small">A set can have up to {limits.entriesPerSet} cards.</p>}
        {half > 0 && <p className="stl-status" role="status" data-tone="error">{half === 1 ? "One card is missing its question or answer." : `${half} cards are missing a question or an answer.`}</p>}
      </div>
      <Foot busy={busy} error={error} onClose={onClose} disabled={!filled.length || half > 0 || (!set && !title.trim())} save={filled.length ? `Save ${filled.length} ${filled.length === 1 ? "card" : "cards"}` : "Save"} />
    </Modal>
  );
}

/** One card or question, corrected. Its hint, steps and source stay; a changed answer drops the source, which was for the old words. */
export function EntryDialog({ entry, limits, onSave, onClose }) {
  const uid = useId();
  const [prompt, setPrompt] = useState(entry.prompt);
  const [answer, setAnswer] = useState(entry.kind === "choice" ? "" : entry.answer);
  const [options, setOptions] = useState(entry.options ?? []);
  const [right, setRight] = useState(entry.kind === "choice" ? entry.answer : 0);
  const [explanation, setExplanation] = useState(entry.explanation ?? "");
  const { busy, error, submit } = useSaving(onSave, onClose);
  const values = () => {
    const { id: _id, setId: _set, setTitle: _title, progress: _progress, source, ...rest } = entry;
    const same = entry.kind === "choice" ? right === entry.answer && options.every((option, index) => option === entry.options[index]) : answer === entry.answer;
    return { ...rest, prompt, ...(entry.kind === "choice" ? { options, answer: right } : { answer }), explanation, ...(source && same ? { source } : {}) };
  };
  return (
    <Modal open onClose={onClose} title={entry.kind === "card" ? "Edit card" : "Edit question"} size="lg" onSubmit={submit(values)}>
      <div className="stl-form">
        <label htmlFor={`${uid}-prompt`}>Question</label>
        <textarea id={`${uid}-prompt`} rows={3} maxLength={limits.promptLength} value={prompt} autoFocus required onChange={(event) => setPrompt(event.target.value)} />
        {entry.kind === "choice" ? (
          <fieldset className="stl-options"><legend>Answers, with the right one marked</legend>{options.map((option, index) => (
            <div key={index}><input type="radio" name={`${uid}-right`} checked={right === index} aria-label={`Answer ${index + 1} is right`} onChange={() => setRight(index)} /><input aria-label={`Answer ${index + 1}`} value={option} maxLength={limits.promptLength} required onChange={(event) => setOptions((current) => current.map((item, at) => (at === index ? event.target.value : item)))} /></div>
          ))}</fieldset>
        ) : <><label htmlFor={`${uid}-answer`}>Answer</label><textarea id={`${uid}-answer`} rows={3} maxLength={limits.answerLength} value={answer} required onChange={(event) => setAnswer(event.target.value)} /></>}
        <label htmlFor={`${uid}-why`}>Explanation <span>(optional)</span></label>
        <textarea id={`${uid}-why`} rows={2} maxLength={limits.answerLength} value={explanation} onChange={(event) => setExplanation(event.target.value)} />
      </div>
      <Foot busy={busy} error={error} onClose={onClose} disabled={!prompt.trim() || (entry.kind === "choice" ? options.some((option) => !option.trim()) : !answer.trim())} />
    </Modal>
  );
}

export function ConfirmDialog({ title, children, action, onSave, onClose }) {
  const { busy, error, submit } = useSaving(onSave, onClose);
  return <Modal open onClose={onClose} title={title} onSubmit={submit(() => null)}><div className="stl-form">{children}</div><Foot busy={busy} error={error} onClose={onClose} save={action} danger /></Modal>;
}

export function RenameDialog({ set, subjects, limits, onSave, onClose }) {
  const uid = useId();
  const [title, setTitle] = useState(set.title);
  const [subject, setSubject] = useState(set.subjectId);
  const { busy, error, submit } = useSaving(onSave, onClose);
  return (
    <Modal open onClose={onClose} title="Rename or move" onSubmit={submit(() => ({ title, subjectId: subject }))}>
      <div className="stl-form"><label htmlFor={`${uid}-title`}>Title</label><input id={`${uid}-title`} value={title} maxLength={limits.titleLength} autoFocus required onChange={(event) => setTitle(event.target.value)} /><SubjectPick subjects={subjects} value={subject} onChange={setSubject} /></div>
      <Foot busy={busy} error={error} onClose={onClose} disabled={!title.trim()} />
    </Modal>
  );
}
