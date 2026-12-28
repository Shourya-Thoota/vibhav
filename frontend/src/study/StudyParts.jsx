import { createContext, useContext, useEffect, useRef, useState } from "react";
import { BookmarkPlus, Check, FileText, Lightbulb } from "lucide-react";
import { savedSetId, study } from "./study-client.js";
import { widgetEntries, widgetTitle } from "./review-model.js";
import "./study-parts.css";

// Small pieces shared by the widgets in a reply and the Study library: a hint, a worked solution, where a card came from, and saving a
// reply's cards.

/** Where a widget is: { conversationId, openLibrary }. Null where nothing can be saved (a shared or signed-out view). */
export const StudyPlaceContext = createContext(null);

/** A hint, shown only when asked for. Answers given after it are marked as helped. */
export function Hint({ text, shown, onShow }) {
  if (!text) return null;
  return shown
    ? <p className="study-hint" role="status"><Lightbulb size={15} strokeWidth={1.9} aria-hidden="true" /><span><strong>Hint:</strong> {text}</span></p>
    : <button type="button" className="study-hint__ask" onClick={onShow}><Lightbulb size={15} strokeWidth={1.9} aria-hidden="true" /> Show a hint</button>;
}

/** The worked solution, one step at a time on request, or all of it. */
export function WorkedSteps({ steps }) {
  const [shown, setShown] = useState(0);
  if (!steps?.length) return null;
  return (
    <div className="study-steps">
      {shown > 0 && <ol aria-label="Worked solution">{steps.slice(0, shown).map((step, index) => <li key={index}>{step}</li>)}</ol>}
      {shown < steps.length && (
        <div className="study-steps__more">
          <button type="button" className="btn btn--quiet" onClick={() => setShown(shown + 1)}>{shown ? "Next step" : "Work through it"}</button>
          {shown > 0 && steps.length - shown > 1 && <button type="button" className="btn btn--quiet" onClick={() => setShown(steps.length)}>Show all {steps.length} steps</button>}
        </div>
      )}
      <span className="sr-only" role="status">{shown ? `Step ${shown} of ${steps.length}` : ""}</span>
    </div>
  );
}

/** The words of a file a card says it came from, and whether they are really there. Unchecked is said as unchecked. */
export function SourceNote({ source, as: Tag = "p" }) {
  if (!source?.quote) return null;
  const state = source.found === true ? "found" : source.found === false ? "missing" : "unchecked";
  return (
    <Tag className="study-source" data-state={state}>
      <FileText size={14} strokeWidth={1.9} aria-hidden="true" />
      <span>
        <q>{source.quote}</q>{" "}
        <span className="study-source__state">{state === "found" ? `In ${source.name}.` : state === "missing" ? "These words aren't in your files, so check this one." : source.name ? `Said to be from ${source.name}. Not checked.` : "Not checked."}</span>
      </span>
    </Tag>
  );
}

/** The widget's items with each source's `found` filled in from the session's own files. Nothing is asked when there is nothing to check. */
export function useCheckedSources(items) {
  const place = useContext(StudyPlaceContext);
  const conversationId = place?.conversationId;
  const [checked, setChecked] = useState(null);
  const quotes = items.map((item) => item.source?.quote ?? "");
  const key = conversationId && quotes.some(Boolean) ? `${conversationId}\n${quotes.join("\n")}` : "";
  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    study.checkSources(conversationId, quotes.map((quote) => ({ quote }))).then(({ results }) => { if (!cancelled) setChecked({ key, results }); }).catch(() => {});
    return () => { cancelled = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` is every quote and the session
  if (!key || checked?.key !== key) return items;
  return items.map((item, index) => {
    const result = checked.results[index];
    return item.source && ["found", "missing"].includes(result?.status) ? { ...item, source: { ...item.source, found: result.status === "found", name: result.file ?? item.source.name } } : item;
  });
}

/** "Save to library" on a reply's cards or quiz. */
export function SaveToLibrary({ widget }) {
  const place = useContext(StudyPlaceContext);
  const [state, setState] = useState("idle"); // idle | saving | saved
  const [error, setError] = useState("");
  const saved = useRef(null);
  if (!place) return null;
  async function save() {
    if (state === "saving") return;
    setState("saving"); setError("");
    try {
      const id = await savedSetId(place.conversationId, JSON.stringify(widgetEntries(widget)));
      await study.createSet({ id, kind: widget.kind === "flashcards" ? "flashcards" : "test", title: widgetTitle(widget), entries: widgetEntries(widget), ...(place.conversationId ? { conversationId: place.conversationId } : {}) });
      saved.current = id;
      setState("saved");
    } catch (failure) {
      setState("idle");
      setError(failure?.message || "That couldn't be saved. Try again.");
    }
  }
  return (
    <div className="study-save">
      {state === "saved" ? (
        <><span role="status"><Check size={15} strokeWidth={2.2} aria-hidden="true" /> In your Study library</span><button type="button" className="btn btn--quiet" onClick={() => place.openLibrary(`set=${saved.current}`)}>Open it</button></>
      ) : (
        <button type="button" className="btn btn--quiet" disabled={state === "saving"} onClick={() => void save()}><BookmarkPlus size={16} strokeWidth={1.9} aria-hidden="true" /> {state === "saving" ? "Saving…" : "Save to library"}</button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
