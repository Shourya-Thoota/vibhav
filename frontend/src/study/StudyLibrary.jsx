import { clearExamDrafts } from "./exam-drafts.js";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { ArrowLeft, CalendarDays, Download, FileText, Layers, ListChecks, MoreHorizontal, NotebookPen, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { IconButton, Menu, MenuItem, MenuSeparator, Select } from "../components/ui.jsx";
import { saveFile } from "../components/PrivateMedia.jsx";
import { CardsDialog, ConfirmDialog, EntryDialog, NoteDialog, RenameDialog, SubjectDialog, subjectOptions } from "./StudyEditors.jsx";
import { SourceNote } from "./StudyParts.jsx";
import StudyExam from "./StudyExam.jsx";
import StudyProfileCard from "./StudyProfileCard.jsx";
import StudyReview from "./StudyReview.jsx";
import { useStudySnapshot } from "./useStudySnapshot.js";
import { study } from "./study-client.js";
import { EVIDENCE_RULE, MAX_EXAM, answerText, dayText, evidence, examMode, examRanges, plural, suggestions, sumRecent, whenText } from "./review-model.js";
import "../study-widgets.css";
import "./study-library.css";

// The Study library (roadmap 26 and 29): subjects, saved cards and tests, notes, the files from study sessions, what to go over next and
// what the answers so far show. Everything on it comes from /api/study; nothing is estimated, and where there is too little to say
// something, it says that. The view is in the address (?review, ?set=, ?exam=), so Back works and a reload stays put.

const KIND = { flashcards: { Icon: Layers, one: "card", name: "Flashcards" }, test: { Icon: ListChecks, one: "question", name: "Test" }, note: { Icon: NotebookPen, one: "note", name: "Note" } };
const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const sum = (items, field) => items.reduce((total, item) => total + item[field], 0);

export default function StudyLibrary({ view = "", onNavigate, onOpenConversation, onStartSession }) {
  const params = useMemo(() => new URLSearchParams(view), [view]);
  const { data: library, error, load } = useStudySnapshot(study.library, "Your Study library couldn't be loaded.");
  const home = useCallback(() => { void load(); onNavigate(""); }, [load, onNavigate]);

  if (params.has("review") || params.has("practise")) return <main className="page stl-page stl-page--narrow"><h1 className="sr-only">Review</h1><StudyReview key={view} setId={params.get("set")} subjectId={params.get("subject")} everything={params.has("practise")} onClose={home} /></main>;
  if (params.has("exam")) return <ExamPage key={view} part={params.get("part") ?? "1"} setId={params.get("set")} onClose={() => { void load(); onNavigate(`set=${params.get("set")}`); }} />;
  if (!library) {
    return (
      <main className="page stl-page">
        <h1 className="page__title">Study library</h1>
        {error ? <div className="stl-note stl-note--error" role="alert"><p>{error}</p><button type="button" className="btn btn--secondary" onClick={() => void load()}>Try again</button></div> : <p className="stl-note" role="status">Opening your Study library…</p>}
      </main>
    );
  }
  if (params.has("set")) return <SetPage key={params.get("set")} setId={params.get("set")} library={library} onChanged={load} onNavigate={onNavigate} onClose={home} onOpenConversation={onOpenConversation} />;
  return <Home library={library} error={error} subjectId={params.get("subject")} onReload={load} onNavigate={onNavigate} onOpenConversation={onOpenConversation} onStartSession={onStartSession} />;
}

/* -- The library's first page ---------------------------------------------- */

function Home({ library, error, subjectId, onReload, onNavigate, onOpenConversation, onStartSession }) {
  const uid = useId();
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState("");
  const { subjects, today, limits } = library;
  const subject = subjects.find((item) => item.id === subjectId) ?? null;
  const loose = subjectId === "none";
  const inView = (id) => (subject ? id === subject.id : loose ? !id : true);
  const sets = library.sets.filter((set) => inView(set.subjectId));
  const cards = sets.filter((set) => set.kind !== "note");
  const notes = sets.filter((set) => set.kind === "note");
  const files = library.materials.files.filter((file) => inView(file.subjectId));
  const due = sum(cards, "due");
  const fresh = sum(cards, "fresh");
  const next = subject || loose ? [] : suggestions(library);
  const empty = !library.sets.length && !subjects.length && !library.materials.total;
  const close = () => setDialog(null);
  const saved = (message) => { setNotice(message); return onReload(); };
  const scope = subject ? `&subject=${subject.id}` : "";
  const subjectCards = (id) => sum(library.sets.filter((set) => set.kind !== "note" && set.subjectId === id), "due");

  async function exportAll() {
    setNotice("");
    try { await saveFile(new Blob([JSON.stringify(await study.exportAll(), null, 2)], { type: "application/json" }), "vibhavgpt-study-library.json"); setNotice("Exported."); } catch (failure) { setNotice(failure?.message || "That couldn't be exported. Try again."); }
  }

  return (
    <main className="page stl-page">
      <header className="stl-head">
        <div>
          <h1 className="page__title">Study library</h1>
          <p className="stl-lede">Your subjects, cards, tests, notes and study files, and what to go over next.</p>
        </div>
        <div className="stl-actions">
          <Menu label="Add to your library" align="end" trigger={({ ref, open, toggle }) => <button ref={ref} type="button" className="btn btn--primary" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><Plus size={16} aria-hidden="true" /> New</button>}>
            <MenuItem icon={<Layers size={16} />} onSelect={() => setDialog({ kind: "cards" })}>Flashcards</MenuItem>
            <MenuItem icon={<NotebookPen size={16} />} onSelect={() => setDialog({ kind: "note" })}>Note</MenuItem>
            <MenuItem icon={<Plus size={16} />} onSelect={() => setDialog({ kind: "subject" })}>Subject</MenuItem>
          </Menu>
          <Menu label="Library options" align="end" trigger={({ ref, open, toggle }) => <IconButton ref={ref} label="Library options" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><MoreHorizontal size={18} /></IconButton>}>
            <MenuItem icon={<Download size={16} />} onSelect={() => void exportAll()}>Export everything</MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Trash2 size={16} />} tone="danger" onSelect={() => setDialog({ kind: "empty" })}>Delete everything</MenuItem>
          </Menu>
        </div>
      </header>
      <p className="stl-status" role="status">{error || notice}</p>

      {empty ? (
        <section className="stl-empty" aria-labelledby={`${uid}-empty`}>
          <h2 id={`${uid}-empty`}>Nothing here yet</h2>
          <p>Ask Study for flashcards or a quiz, then choose “Save to library” on them. They come back here for review on the days you're likely to need them. You can also write your own.</p>
          <div className="stl-actions"><button type="button" className="btn btn--primary" onClick={() => onStartSession("Flashcards")}>Ask Study for flashcards</button><button type="button" className="btn btn--secondary" onClick={() => setDialog({ kind: "cards" })}>Write my own</button></div>
        </section>
      ) : (
        <div className="stl-columns">
          <nav className="stl-subjects" aria-label="Subjects">
            <button type="button" aria-current={!subject && !loose ? "true" : undefined} onClick={() => onNavigate("")}><span>All</span></button>
            {subjects.map((item) => { const count = subjectCards(item.id); return <button key={item.id} type="button" aria-current={subject?.id === item.id ? "true" : undefined} onClick={() => onNavigate(`subject=${item.id}`)}><span>{item.name}</span>{count > 0 && <small>{count} due</small>}</button>; })}
            {subjects.length > 0 && <button type="button" aria-current={loose ? "true" : undefined} onClick={() => onNavigate("subject=none")}><span>No subject</span></button>}
            <button type="button" className="stl-subjects__add" onClick={() => setDialog({ kind: "subject" })}><Plus size={15} aria-hidden="true" /><span>Add a subject</span></button>
          </nav>

          <div className="stl-main">
            {subject && (
              <section className="stl-subject" aria-labelledby={`${uid}-subject`}>
                <div><h2 id={`${uid}-subject`}>{subject.name}</h2>{subject.goal && <p>{subject.goal}</p>}{subject.targetDate && <p className="stl-small"><CalendarDays size={14} aria-hidden="true" /> {subject.targetDate < today ? `Your date was ${dayText(subject.targetDate)}.` : `Ready by ${dayText(subject.targetDate, { weekday: "long", month: "long", day: "numeric" })}.`}</p>}</div>
                <div className="stl-actions"><button type="button" className="btn btn--quiet" onClick={() => setDialog({ kind: "subject", subject })}><Pencil size={15} aria-hidden="true" /> Edit</button><button type="button" className="btn btn--quiet" onClick={() => setDialog({ kind: "delete-subject", subject })}><Trash2 size={15} aria-hidden="true" /> Delete</button></div>
              </section>
            )}

            <section className="stl-next" aria-labelledby={`${uid}-next`}>
              <div>
                <h2 id={`${uid}-next`}>{due ? `${plural(due, "card")} to review today` : fresh ? `${plural(fresh, "new card")} to start` : cards.length ? "Nothing due today" : "No cards here yet"}</h2>
                <p>{due ? (fresh ? `And ${plural(fresh, "new one")} when you're ready.` : "Going over them today keeps them from slipping.") : fresh ? "You get ten new cards at a time." : cards.length ? nextText(cards, today) : "Save flashcards or a quiz from a study session, or write your own."}</p>
              </div>
              {(due > 0 || fresh > 0) && !loose && <button type="button" className="btn btn--primary" onClick={() => onNavigate(`review${scope}`)}>{due ? "Start reviewing" : "Start"}</button>}
              {next.length > 0 && (
                <ul className="stl-suggestions" aria-label="Also worth doing">
                  {next.map((item) => (
                    <li key={item.id}>
                      <button type="button" onClick={() => (item.kind === "review" ? onNavigate(`review&subject=${item.subjectId}`) : item.kind === "set" ? onNavigate(`practise&set=${item.setId}`) : onOpenConversation(item.file.conversation.id, "study"))}><strong>{item.title}</strong><span>{item.reason}</span></button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {!subject && !loose && cards.length > 0 && <Schedule library={library} />}

            <section className="stl-section" aria-labelledby={`${uid}-sets`}>
              <div className="stl-section__head"><h2 id={`${uid}-sets`}>Cards and tests</h2><button type="button" className="btn btn--quiet" onClick={() => setDialog({ kind: "cards" })}><Plus size={15} aria-hidden="true" /> New flashcards</button></div>
              {cards.length ? <ul className="stl-list">{cards.map((set) => <SetRow key={set.id} set={set} onOpen={() => onNavigate(`set=${set.id}`)} today={today} />)}</ul> : <p className="stl-small">Nothing saved here yet.</p>}
            </section>

            <section className="stl-section" aria-labelledby={`${uid}-notes`}>
              <div className="stl-section__head"><h2 id={`${uid}-notes`}>Notes</h2><button type="button" className="btn btn--quiet" onClick={() => setDialog({ kind: "note" })}><Plus size={15} aria-hidden="true" /> New note</button></div>
              {notes.length ? <ul className="stl-list">{notes.map((set) => <li key={set.id}><button type="button" className="stl-row" onClick={() => onNavigate(`set=${set.id}`)}><NotebookPen size={18} strokeWidth={1.7} aria-hidden="true" /><span className="stl-row__text"><strong>{set.title}</strong><span>{set.excerpt}</span></span></button></li>)}</ul> : <p className="stl-small">Nothing written here yet.</p>}
            </section>

            <section className="stl-section" aria-labelledby={`${uid}-files`}>
              <div className="stl-section__head"><h2 id={`${uid}-files`}>Files</h2></div>
              {files.length ? (
                <ul className="stl-list">
                  {files.map((file) => (
                    <li key={file.id} className="stl-file">
                      <button type="button" className="stl-row" onClick={() => onOpenConversation(file.conversation.id, "study")}><FileText size={18} strokeWidth={1.7} aria-hidden="true" /><span className="stl-row__text"><strong>{file.name}</strong><span>{sizeText(file.sizeBytes)} · from “{file.conversation.title}”</span></span></button>
                      {subjects.length > 0 && <Select label={`Subject for ${file.name}`} size="sm" align="end" value={file.subjectId ?? ""} options={subjectOptions(subjects)} onChange={(id) => { study.moveFile(file.id, id || null).then(() => saved("Moved.")).catch((failure) => setNotice(failure?.message || "That couldn't be moved.")); }} />}
                    </li>
                  ))}
                </ul>
              ) : <p className="stl-small">Files you add to a study session appear here.</p>}
              {library.materials.total > library.materials.files.length && <p className="stl-small">Showing the newest {library.materials.files.length} of {library.materials.total.toLocaleString("en-US")} files.</p>}
            </section>

            {cards.length > 0 && <Progress cards={cards} subjects={subject || loose ? [] : subjects} onNavigate={onNavigate} />}
            {!subject && !loose && <StudyProfileCard initial={library} />}
          </div>
        </div>
      )}
      {empty && <StudyProfileCard initial={library} />}

      {dialog?.kind === "subject" && <SubjectDialog subject={dialog.subject} today={today} limits={limits} onClose={close} onSave={async (values) => { const { subject: made } = dialog.subject ? await study.updateSubject(dialog.subject.id, values) : await study.createSubject(values); await saved("Saved."); onNavigate(`subject=${made.id}`); }} />}
      {dialog?.kind === "cards" && <CardsDialog subjects={subjects} subjectId={subject?.id ?? null} limits={limits} onClose={close} onSave={async (values) => { await study.createSet({ kind: "flashcards", ...values }); await saved("Saved."); }} />}
      {dialog?.kind === "note" && <NoteDialog subjects={subjects} subjectId={subject?.id ?? null} limits={limits} onClose={close} onSave={async (values) => { await study.createSet({ kind: "note", ...values }); await saved("Saved."); }} />}
      {dialog?.kind === "delete-subject" && <ConfirmDialog title={`Delete ${dialog.subject.name}?`} action="Delete subject" onClose={close} onSave={async () => { await study.deleteSubject(dialog.subject.id); await saved("Deleted."); onNavigate(""); }}><p>Its cards, notes and files stay in your library, without a subject.</p></ConfirmDialog>}
      {dialog?.kind === "empty" && <ConfirmDialog title="Delete your whole Study library?" action="Delete everything" onClose={close} onSave={async () => { await study.deleteAll(); clearExamDrafts(); await saved("Your Study library is empty."); onNavigate(""); }}><p>This deletes every subject, card, test and note here, and every answer you've given. It can't be undone, so export first if you might want them.</p><p>Your study sessions, the files in them and your learning profile stay.</p></ConfirmDialog>}
    </main>
  );
}

function nextText(cards, today) {
  const days = cards.map((set) => set.nextDueOn).filter(Boolean).sort();
  return days.length ? `The next ones come back ${whenText(days[0], today)}.` : "Everything here has been gone over.";
}

function SetRow({ set, onOpen, today }) {
  const { Icon, one } = KIND[set.kind];
  const shown = evidence(set.recent);
  const facts = [plural(set.entries, one), set.due > 0 && `${set.due} due`, set.fresh > 0 && `${set.fresh} new`, !set.due && set.nextDueOn && `next ${whenText(set.nextDueOn, today)}`].filter(Boolean);
  return (
    <li>
      <button type="button" className="stl-row" onClick={onOpen}>
        <Icon size={18} strokeWidth={1.7} aria-hidden="true" />
        <span className="stl-row__text"><strong>{set.title}</strong><span>{facts.join(" · ")}</span></span>
        {["strong", "mixed", "weak"].includes(shown.state) && <span className="stl-tag" data-state={shown.state}>{shown.label}</span>}
      </button>
    </li>
  );
}

/** The next two weeks, one bar a day. Each bar is also a sentence for a screen reader. */
function Schedule({ library }) {
  const uid = useId();
  const most = Math.max(1, ...library.schedule.map((day) => day.count));
  const total = library.schedule.reduce((all, day) => all + day.count, 0);
  if (!total && !library.later) return null;
  return (
    <section className="stl-section" aria-labelledby={`${uid}-title`}>
      <div className="stl-section__head"><h2 id={`${uid}-title`}>The next two weeks</h2></div>
      <ol className="stl-schedule">
        {library.schedule.map((day, index) => (
          <li key={day.date} data-none={day.count ? undefined : ""}>
            <span className="sr-only">{dayText(day.date, { weekday: "long", month: "long", day: "numeric" })}: {day.count ? plural(day.count, "card") : "none"}</span>
            <span className="stl-schedule__count" aria-hidden="true">{day.count || ""}</span>
            <span className="stl-schedule__bar" aria-hidden="true"><span style={{ transform: `scaleY(${day.count / most})` }} /></span>
            <span className="stl-schedule__day" aria-hidden="true">{index === 0 ? "Today" : <>{dayText(day.date, { weekday: "narrow" })}<small>{dayText(day.date, { day: "numeric" })}</small></>}</span>
          </li>
        ))}
      </ol>
      <p className="stl-small">{library.later > 0 ? `${plural(library.later, "more card")} after that. ` : ""}A card waits 1, 3, 7, 14, then 30 days as you keep getting it right. A miss brings it back the next day.</p>
    </section>
  );
}

function Progress({ cards, subjects, onNavigate }) {
  const uid = useId();
  const groups = [
    ["weak", "Needs work"], ["strong", "Going well"], ["mixed", "Mixed"], ["early", "Not enough answers yet"], ["none", "No answers yet"],
  ].map(([state, title]) => ({ state, title, sets: cards.filter((set) => evidence(set.recent).state === state) })).filter((group) => group.sets.length);
  const bySubject = subjects.map((subject) => ({ subject, shown: evidence(sumRecent(cards.filter((set) => set.subjectId === subject.id))) })).filter(({ shown }) => shown.state !== "none");
  return (
    <section className="stl-section" aria-labelledby={`${uid}-title`}>
      <div className="stl-section__head"><h2 id={`${uid}-title`}>What your answers show</h2></div>
      {bySubject.length > 0 && <dl className="stl-evidence stl-evidence--subjects">{bySubject.map(({ subject, shown }) => <div key={subject.id}><dt>{subject.name}</dt><dd><span className="stl-tag" data-state={shown.state}>{shown.label}</span> {shown.detail}</dd></div>)}</dl>}
      {groups.map((group) => (
        <div key={group.state} className="stl-group">
          <h3>{group.title}</h3>
          <ul className="stl-evidence">
            {group.sets.map((set) => {
              const levels = set.recent.levels.filter((item) => item.answers >= 4).map((item) => `${item.level} ${item.unaided}/${item.answers}`);
              return <li key={set.id}><button type="button" className="stl-link" onClick={() => onNavigate(`set=${set.id}`)}>{set.title}</button><span>{evidence(set.recent).detail || plural(set.entries, KIND[set.kind].one)}{levels.length > 1 ? ` (${levels.join(", ")})` : ""}{set.recent.selfMarked > 0 ? `, ${set.recent.selfMarked} marked by you` : ""}</span></li>;
            })}
          </ul>
        </div>
      ))}
      <p className="stl-small">{EVIDENCE_RULE}</p>
    </section>
  );
}

/* -- One set or note -------------------------------------------------------- */

function SetPage({ setId, library, onChanged, onNavigate, onClose, onOpenConversation }) {
  const uid = useId();
  const readSet = useCallback(() => study.set(setId), [setId]);
  const { data, error, load, replace: setData } = useStudySnapshot(readSet, "That couldn't be opened.");
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState("");
  const { limits, subjects } = library;
  const back = <button type="button" className="btn btn--quiet stl-back" onClick={onClose}><ArrowLeft size={16} aria-hidden="true" /> Study library</button>;
  if (!data) return <main className="page stl-page stl-page--narrow">{back}{error ? <div className="stl-note stl-note--error" role="alert"><p>{error}</p><button type="button" className="btn btn--secondary" onClick={() => void load()}>Try again</button></div> : <p className="stl-note" role="status">Opening…</p>}</main>;

  const { set, entries, today } = data;
  const { Icon, one, name } = KIND[set.kind];
  const listed = library.sets.find((item) => item.id === setId);
  const subject = subjects.find((item) => item.id === set.subjectId);
  const shown = listed && set.kind !== "note" ? evidence(listed.recent) : null;
  const waiting = entries.filter((entry) => !entry.progress || (entry.progress.dueOn && entry.progress.dueOn <= today)).length;
  const answered = entries.some((entry) => entry.progress);
  const close = () => setDialog(null);
  const after = async (result, message) => { if (result) setData(result); setNotice(message); await onChanged(); };

  return (
    <main className="page stl-page stl-page--narrow">
      {back}
      <header className="stl-head">
        <div><p className="stl-small"><Icon size={15} aria-hidden="true" /> {[name, subject?.name].filter(Boolean).join(" · ")}</p><h1 className="page__title">{set.title}</h1>{shown && <p className="stl-lede">{[plural(entries.length, one), shown.detail ? `${shown.label.toLowerCase()}: ${shown.detail}` : shown.label.toLowerCase()].join(" · ")}</p>}</div>
        <div className="stl-actions">
          {set.kind === "note" && <button type="button" className="btn btn--primary" onClick={() => setDialog({ kind: "note" })}><Pencil size={15} aria-hidden="true" /> Edit</button>}
          <Menu label="Set options" align="end" trigger={({ ref, open, toggle }) => <IconButton ref={ref} label="More options" aria-haspopup="menu" aria-expanded={open} onClick={toggle}><MoreHorizontal size={18} /></IconButton>}>
            <MenuItem icon={<Pencil size={16} />} onSelect={() => setDialog({ kind: "rename" })}>Rename or move</MenuItem>
            {set.conversationId && <MenuItem icon={<ArrowLeft size={16} />} onSelect={() => onOpenConversation(set.conversationId, "study")}>Open the session it came from</MenuItem>}
            {answered && <MenuItem icon={<RotateCcw size={16} />} onSelect={() => setDialog({ kind: "reset" })}>Start over</MenuItem>}
            <MenuSeparator />
            <MenuItem icon={<Trash2 size={16} />} tone="danger" onSelect={() => setDialog({ kind: "delete" })}>Delete</MenuItem>
          </Menu>
        </div>
      </header>
      <p className="stl-status" role="status">{error || notice}</p>

      {set.kind === "note" ? <div className="stl-notebody">{set.body}</div> : (
        <>
          <div className="stl-actions">
            {entries.length > 0 && <button type="button" className="btn btn--primary" onClick={() => onNavigate(waiting ? `review&set=${setId}` : `practise&set=${setId}`)}>{waiting ? "Review" : "Practise anyway"}</button>}
            {entries.length > MAX_EXAM ? (
              <Menu label="Practice exam" align="start" trigger={({ ref, open, toggle }) => (
                <button ref={ref} type="button" className="btn btn--secondary" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>Practice exam</button>
              )}>
                {examRanges(entries.length).map(({ start, label }, index) => (
                  <MenuItem key={start} onSelect={() => onNavigate(`exam&set=${setId}&part=${index + 1}`)}>{label}</MenuItem>
                ))}
              </Menu>
            ) : entries.length > 1 && <button type="button" className="btn btn--secondary" onClick={() => onNavigate(`exam&set=${setId}`)}>Practice exam</button>}
            {entries.length < limits.entriesPerSet && <button type="button" className="btn btn--quiet" onClick={() => setDialog({ kind: "cards" })}><Plus size={15} aria-hidden="true" /> Add cards</button>}
          </div>
          <ol className="stl-entries" aria-label={`${plural(entries.length, one)} in this set`}>
            {entries.map((entry) => (
              <li key={entry.id}>
                <div><p className="stl-entries__prompt">{entry.prompt}</p><p>{answerText(entry)}</p><SourceNote source={entry.source} /><p className="stl-small">{entry.progress ? `${entry.progress.lastCorrect ? "Right" : "Missed"} last time${entry.progress.dueOn ? `, back ${whenText(entry.progress.dueOn, today)}` : ", done before your date"}` : "New"}</p></div>
                <div className="stl-entries__tools"><IconButton label={`Edit “${entry.prompt}”`} onClick={() => setDialog({ kind: "entry", entry })}><Pencil size={16} /></IconButton><IconButton label={`Delete “${entry.prompt}”`} onClick={() => setDialog({ kind: "delete-entry", entry })}><Trash2 size={16} /></IconButton></div>
              </li>
            ))}
          </ol>
          {!entries.length && <p className="stl-note" id={`${uid}-none`}>This set is empty.</p>}
        </>
      )}

      {dialog?.kind === "rename" && <RenameDialog set={set} subjects={subjects} limits={limits} onClose={close} onSave={async (values) => after(await study.updateSet(setId, values), "Saved.")} />}
      {dialog?.kind === "note" && <NoteDialog note={set} subjects={subjects} limits={limits} onClose={close} onSave={async (values) => after(await study.updateSet(setId, values), "Saved.")} />}
      {dialog?.kind === "cards" && <CardsDialog set={{ title: set.title, count: entries.length }} subjects={subjects} limits={limits} onClose={close} onSave={async (values) => after(await study.addEntries(setId, values.entries), "Added.")} />}
      {dialog?.kind === "entry" && <EntryDialog entry={dialog.entry} limits={limits} onClose={close} onSave={async (entry) => { const result = await study.updateEntry(dialog.entry.id, entry); clearExamDrafts(setId, dialog.entry.id); return after(result, "Saved."); }} />}
      {dialog?.kind === "delete-entry" && <ConfirmDialog title="Delete this card?" action="Delete card" onClose={close} onSave={async () => { const result = await study.deleteEntry(dialog.entry.id); clearExamDrafts(setId, dialog.entry.id); return after(result, "Deleted."); }}><p>“{dialog.entry.prompt}” and your answers to it are deleted. This can't be undone.</p></ConfirmDialog>}
      {dialog?.kind === "reset" && <ConfirmDialog title={`Start ${set.title} over?`} action="Start over" onClose={close} onSave={async () => { await study.resetSet(setId); clearExamDrafts(setId); await after(await study.set(setId), "Every card here is new again."); }}><p>The cards stay. Your answers to them are deleted, so each one is new again. This can't be undone.</p></ConfirmDialog>}
      {dialog?.kind === "delete" && <ConfirmDialog title={`Delete ${set.title}?`} action="Delete" onClose={close} onSave={async () => { await study.deleteSet(setId); clearExamDrafts(setId); onClose(); }}><p>{set.kind === "note" ? "This note is deleted." : "The cards and your answers to them are deleted."} This can't be undone.</p></ConfirmDialog>}
    </main>
  );
}

/* -- A practice exam from a saved set ---------------------------------------- */

function ExamPage({ setId, part, onClose }) {
  const [paper, setPaper] = useState(null);
  const [error, setError] = useState("");
  const [unsaved, setUnsaved] = useState([]);
  const [saving, setSaving] = useState(false);
  const [sent, setSent] = useState({});
  const [confirmLeave, setConfirmLeave] = useState(false);
  const pending = saving || unsaved.length > 0;
  const leave = () => unsaved.length ? setConfirmLeave(true) : onClose();
  useEffect(() => {
    if (!pending) return;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);
  const load = useCallback(async () => { try { setPaper(await study.set(setId)); setError(""); } catch (failure) { setError(failure?.message || "That couldn't be opened."); } }, [setId]);
  useEffect(() => { void load(); }, [load]);
  const range = useMemo(() => examRanges(paper?.entries.length ?? 0).find((_, index) => String(index + 1) === part), [paper, part]);
  const entries = useMemo(() => range ? paper.entries.slice(range.start, range.end) : [], [paper, range]);
  // Keep existing first-part drafts and separate later parts of equal length.
  const storageKey = `vibhavgpt:study-exam:${setId}${part === "1" ? "" : `:${part}`}`;

  // One at a time, in order. What could not be saved is kept and offered again.
  async function saveAll(events) {
    setSaving(true);
    const failed = [];
    for (const item of events) {
      const { replaces, ...event } = item;
      try {
        // Undo and answer are both idempotent. A failed undo must never create a second mark.
        if (replaces) await study.undoAnswer(replaces);
        await study.answer(event);
      } catch { failed.push(item); }
    }
    setUnsaved(failed); setSaving(false);
  }
  const eventFor = (index, correct, selfMarked) => ({ clientEventId: crypto.randomUUID(), entryId: entries[index].id, mode: examMode(entries[index]) === "choose" ? "choose" : examMode(entries[index]) === "type" ? "type" : "recall", correct, hinted: false, selfMarked });
  function finished(answers) {
    // A blank is not an answer, and a longer one waits for the learner's own mark.
    const events = Object.entries(answers).filter(([index]) => examMode(entries[index]) !== "write").map(([index, given]) => [index, eventFor(index, entries[index].kind === "choice" ? given === entries[index].answer : given.correct, false)]);
    setSent(Object.fromEntries(events.map(([index, event]) => [index, event.clientEventId])));
    void saveAll(events.map(([, event]) => event));
  }
  // Marked, or marked differently: the earlier answer is taken back first, so one question is one answer.
  async function marked(index, { correct }) {
    const event = eventFor(index, correct, true);
    const earlier = sent[index];
    setSent((current) => ({ ...current, [index]: event.clientEventId }));
    await saveAll([{ ...event, replaces: earlier }]);
  }

  return (
    <main className="page stl-page stl-page--narrow">
      <button type="button" className="btn btn--quiet stl-back" disabled={saving} onClick={leave}><ArrowLeft size={16} aria-hidden="true" /> {paper?.set.title ?? "Back"}</button>
      <h1 className="page__title">Practice exam</h1>
      {error && <div className="stl-note stl-note--error" role="alert"><p>{error}</p><button type="button" className="btn btn--secondary" onClick={() => void load()}>Try again</button></div>}
      {!paper && !error && <p className="stl-note" role="status">Opening…</p>}
      {paper && !range && <p role="alert">These questions are no longer available. Return to the set to choose another practice exam.</p>}
      {range && paper.entries.length > MAX_EXAM && <p className="stl-small">{range.label} of {paper.entries.length}</p>}
      {confirmLeave && <ConfirmDialog title="Leave without saving?" action="Leave without saving" onSave={onClose} onClose={() => setConfirmLeave(false)}>
        <p>You won't be able to retry these unsaved answers after leaving. Cancel to try saving again.</p>
      </ConfirmDialog>}
      {saving && <p role="status">Saving answers…</p>}
      {unsaved.length > 0 && <div className="stl-note stl-note--error" role="alert"><p>{plural(unsaved.length, "answer")} couldn't be saved.</p><button type="button" className="btn btn--secondary" disabled={saving} onClick={() => void saveAll(unsaved)}>{saving ? "Saving…" : "Save again"}</button></div>}
      {entries.length > 0 && <StudyExam markingDisabled={pending} entries={entries} storageKey={storageKey} onFinish={finished} onMark={(index, result) => void marked(index, result)} onLeave={onClose} footer={<button type="button" className="btn btn--primary" disabled={saving} onClick={leave}>Done</button>} />}
    </main>
  );
}
