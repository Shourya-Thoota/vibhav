import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowUp, BookOpen, Brain, Check, ChevronDown, ChevronLeft, ChevronRight, Code2, Download, FileText, Image as ImageIcon, Layers, Library,
  ListChecks, Menu, MessageSquare, Mic, PanelLeft, Pause, Play, Plus, RotateCcw, Search, SquarePen,
} from "lucide-react";
import BuddyFigure from "../buddy/BuddyFigure.jsx";
import { DEFAULT_BUDDY } from "../buddy/buddy-model.js";
import { useTypewriter } from "./Typing.jsx";
import { BUDDY_NAME, BUILD, CHAT, GREETING, IMAGE, SCENES, DEMO_LABEL, DEMO_NOTE, SIDEBAR, SIDEBAR_NEW, STUDY, type SceneId } from "./product-demo-script";
import { Lighthouse } from "./ProductDemoPicture";
import "./product-demo.css";

// The small demo beside the signed-out entrance and the sign-in page: the preview the homepage had before 2026-12-24 (and that
// vibhavthoota.dev shows). It recreates the signed-in workspace (sidebar, the Chat / Image / Build switch, the composer, the buddy) and
// plays a scripted Chat, Study, Build and Image. Nothing in it calls a model or an API: every word is in product-demo-script.ts, and the
// frame says so. It tours the four on its own while it is on screen, stops touring once the visitor picks one or uses a control inside
// it, pauses with its Pause button, and with reduced motion shows each one finished, with no typing, and does not tour.

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Steps through `delays` (ms before each next stage) while `running`; `instant` jumps to the end. Calls `onDone` once at the end. */
function useTimeline(delays: readonly number[], running: boolean, instant: boolean, onDone?: () => void) {
  const [stage, setStage] = useState(instant ? delays.length : 0);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => { if (instant) setStage(delays.length); }, [instant, delays.length]);
  useEffect(() => {
    if (!running || instant || stage >= delays.length) return undefined;
    const id = window.setTimeout(() => setStage((value) => value + 1), delays[stage]);
    return () => window.clearTimeout(id);
  }, [stage, running, instant, delays]);
  useEffect(() => { if (stage >= delays.length) done.current?.(); }, [stage, delays.length]);
  return stage;
}

const TYPE_MS = 34;
/** How long the composer takes to type `text`, for the timelines. */
const typingTime = (text: string) => text.length * TYPE_MS + 450;

/** Text typed into the composer a character at a time, as a person would; it holds still while paused. */
function useTyping(text: string, active: boolean, instant: boolean) {
  const [count, setCount] = useState(instant ? text.length : 0);
  useEffect(() => { if (instant) setCount(text.length); }, [instant, text.length]);
  useEffect(() => {
    if (!active || instant || count >= text.length) return undefined;
    const id = window.setTimeout(() => setCount((value) => value + 1), TYPE_MS * (text[count] === " " ? 0.6 : 1));
    return () => window.clearTimeout(id);
  }, [active, instant, count, text]);
  return text.slice(0, count);
}

/** A reply that writes itself in, with the app's own typewriter (Typing.jsx). */
function Reply({ paragraphs, onTick }: { paragraphs: readonly string[]; onTick?: () => void }) {
  const { shown } = useTypewriter(paragraphs.join("\n\n"), { onTick });
  return <div className="pdemo-reply">{shown.split("\n\n").map((text, index) => <p key={index}>{text}</p>)}</div>;
}

function ModelTag({ name }: { name: string }) {
  return (
    <span className="pdemo-modelTag">
      <img src="/brand/vibhavgpt-icon-32.png" width="14" height="14" alt="" draggable={false} />
      {name}
    </span>
  );
}

function Thinking() {
  return (
    <div className="pdemo-thinking">
      <BuddyFigure buddy={DEFAULT_BUDDY} size={24} alive />
      <span>{BUDDY_NAME} is thinking</span>
      <span className="pdemo-dots" aria-hidden="true"><i /><i /><i /></span>
    </div>
  );
}

function Composer({ text, placeholder = "Ask VibhavOS", model, sending, children }: { text: string; placeholder?: string; model?: string; sending?: boolean; children?: ReactNode }) {
  return (
    <div className="pdemo-composer" data-filled={text ? "true" : undefined}>
      <span className="pdemo-composerIcon"><Plus size={18} /></span>
      <span className="pdemo-composerText">
        {text ? <>{text}<span className="pdemo-caret" aria-hidden="true" /></> : <span className="pdemo-placeholder">{placeholder}</span>}
      </span>
      {children}
      {model && <span className="pdemo-modelPick"><img src="/brand/vibhavgpt-icon-32.png" width="14" height="14" alt="" draggable={false} />{model}<ChevronDown size={14} /></span>}
      <span className="pdemo-send" data-ready={text ? "true" : undefined} data-sending={sending ? "true" : undefined}>{text ? <ArrowUp size={16} /> : <Mic size={16} />}</span>
    </div>
  );
}

function Greeting({ scene, children }: { scene: SceneId; children: ReactNode }) {
  return (
    <div className="pdemo-greeting">
      <BuddyFigure buddy={DEFAULT_BUDDY} size={52} alive className="pdemo-greetingBuddy" label={`${BUDDY_NAME}, your buddy`} />
      <p className="pdemo-greetingTitle">{GREETING[scene]}</p>
      {children}
    </div>
  );
}

function ModeToggle({ study }: { study: boolean }) {
  return (
    <span className="pdemo-modeToggle" aria-hidden="true">
      <span data-on={!study || undefined}>Chat</span>
      <span data-on={study || undefined}>Study</span>
    </span>
  );
}

type SceneProps = { running: boolean; instant: boolean; onDone: () => void; onSent: () => void };

/** Keeps a scrolling pane at its end as content arrives, by setting its own scrollTop (never scrolling the page). */
function usePinnedEnd() {
  const ref = useRef<HTMLDivElement>(null);
  const pin = useCallback(() => { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; }, []);
  return [ref, pin] as const;
}

/* --- Chat ----------------------------------------------------------------------------------------------------------------------- */

const CHAT_DELAYS = [900, typingTime(CHAT.question), 1300, 3000] as const;

function ChatScene({ running, instant, onDone, onSent }: SceneProps) {
  const stage = useTimeline(CHAT_DELAYS, running, instant, onDone);
  const typed = useTyping(CHAT.question, running && stage === 1, instant || stage > 1);
  const [asked, setAsked] = useState<number[]>([]);
  const [waiting, setWaiting] = useState<number | null>(null);
  const [thread, pin] = usePinnedEnd();
  useEffect(() => { if (stage >= 2) onSent(); }, [stage, onSent]);
  useEffect(pin, [stage, asked, waiting, pin]);
  useEffect(() => {
    if (waiting === null) return undefined;
    const id = window.setTimeout(() => { setAsked((list) => [...list, waiting]); setWaiting(null); }, instant ? 0 : 900);
    return () => window.clearTimeout(id);
  }, [waiting, instant]);

  if (stage < 2) {
    return (
      <Greeting scene="chat">
        <Composer text={typed} model={CHAT.model} sending={stage === 1 && typed.length === CHAT.question.length} />
        <ModeToggle study={false} />
      </Greeting>
    );
  }
  const remaining = CHAT.followUps.map((_, index) => index).filter((index) => !asked.includes(index) && index !== waiting);
  return (
    <div className="pdemo-conversation">
      <div className="pdemo-thread" ref={thread}>
        <p className="pdemo-user">{CHAT.question}</p>
        {stage === 2 ? <Thinking /> : (
          <div className="pdemo-assistant">
            <ModelTag name={CHAT.model} />
            {instant ? <div className="pdemo-reply">{CHAT.answer.map((text) => <p key={text}>{text}</p>)}</div> : <Reply paragraphs={CHAT.answer} onTick={pin} />}
          </div>
        )}
        {asked.map((index) => (
          <div key={index} className="pdemo-turn">
            <p className="pdemo-user">{CHAT.followUps[index].question}</p>
            <div className="pdemo-assistant">
              <ModelTag name={CHAT.model} />
              {instant ? <div className="pdemo-reply">{CHAT.followUps[index].answer.map((text) => <p key={text}>{text}</p>)}</div> : <Reply paragraphs={CHAT.followUps[index].answer} onTick={pin} />}
            </div>
          </div>
        ))}
        {waiting !== null && (
          <div className="pdemo-turn">
            <p className="pdemo-user">{CHAT.followUps[waiting].question}</p>
            <Thinking />
          </div>
        )}
      </div>
      <div className="pdemo-dock">
        {stage >= 4 && remaining.length > 0 && (
          <div className="pdemo-suggestions" aria-label="Try a follow-up">
            {remaining.map((index) => (
              <button key={index} type="button" className="pdemo-chip" onClick={() => setWaiting(index)} disabled={waiting !== null}>{CHAT.followUps[index].question}</button>
            ))}
          </div>
        )}
        <Composer text="" placeholder="Ask a follow-up" model={CHAT.model} />
      </div>
    </div>
  );
}

/* --- Study ---------------------------------------------------------------------------------------------------------------------- */

const STUDY_DELAYS = [1000, typingTime(STUDY.request), 1200, 1800, 1700, 1200] as const;

function Flashcards({ stage, instant }: { stage: number; instant: boolean }) {
  const cards = STUDY.cards;
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [marks, setMarks] = useState<Record<number, "know" | "learning">>({});
  const touched = useRef(false);
  // The script flips the first card and marks it known, unless the visitor has already taken the deck over.
  useEffect(() => { if (!touched.current && !instant && stage === 4) setFlipped(true); }, [stage, instant]);
  useEffect(() => {
    if (touched.current || instant || stage !== 5) return;
    setMarks({ 0: "know" });
    setFlipped(false);
    setIndex(1);
  }, [stage, instant]);
  const act = (fn: () => void) => { touched.current = true; fn(); };
  const mark = (value: "know" | "learning") => act(() => {
    setMarks((list) => ({ ...list, [index]: value }));
    setFlipped(false);
    setIndex((value) => Math.min(cards.length - 1, value + 1));
  });
  const known = Object.values(marks).filter((value) => value === "know").length;
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowRight") act(() => { setFlipped(false); setIndex((value) => Math.min(cards.length - 1, value + 1)); });
    if (event.key === "ArrowLeft") act(() => { setFlipped(false); setIndex((value) => Math.max(0, value - 1)); });
  };
  const card = cards[index];
  return (
    <section className="pdemo-cards" aria-label="Flashcards" onKeyDown={onKey}>
      <header className="pdemo-cardsHead">
        <span className="pdemo-eyebrow">Flashcards</span>
        <span className="pdemo-cardsTitle">Jupiter's moons</span>
        <span className="pdemo-progress" aria-hidden="true"><i style={{ width: `${(known / cards.length) * 100}%` }} /></span>
      </header>
      <p className="pdemo-counter" aria-live={touched.current ? "polite" : "off"}>Card {index + 1} of {cards.length}{marks[index] === "know" ? " · known" : ""}</p>
      <button type="button" className="pdemo-card" data-flipped={flipped || undefined} onClick={() => act(() => setFlipped((value) => !value))} aria-label={flipped ? `Answer: ${card.back}. Flip back` : `Question: ${card.front}. Flip to see the answer`}>
        <span className="pdemo-cardInner">
          <span className="pdemo-cardFace"><small>Question</small>{card.front}</span>
          <span className={`pdemo-cardFace pdemo-cardBack`}><small>Answer</small>{card.back}</span>
        </span>
      </button>
      <div className="pdemo-cardControls">
        <button type="button" className="pdemo-iconButton" aria-label="Previous card" disabled={index === 0} onClick={() => act(() => { setFlipped(false); setIndex((value) => value - 1); })}><ChevronLeft size={16} /></button>
        <button type="button" className="pdemo-markLearning" onClick={() => mark("learning")}>Still learning</button>
        <button type="button" className="pdemo-markKnow" onClick={() => mark("know")}><Check size={14} strokeWidth={2.4} /> Know it</button>
        <button type="button" className="pdemo-iconButton" aria-label="Next card" disabled={index === cards.length - 1} onClick={() => act(() => { setFlipped(false); setIndex((value) => value + 1); })}><ChevronRight size={16} /></button>
      </div>
    </section>
  );
}

function StudyScene({ running, instant, onDone, onSent }: SceneProps) {
  const stage = useTimeline(STUDY_DELAYS, running, instant, onDone);
  const typed = useTyping(STUDY.request, running && stage === 1, instant || stage > 1);
  useEffect(() => { if (stage >= 2) onSent(); }, [stage, onSent]);
  const notes = <span className="pdemo-attachment"><FileText size={14} /> {STUDY.notes}</span>;
  if (stage < 2) {
    return (
      <Greeting scene="study">
        <div className="pdemo-attachRow">{notes}</div>
        <Composer text={typed} sending={stage === 1 && typed.length === STUDY.request.length} />
        <ModeToggle study />
        <div className="pdemo-starters" aria-hidden="true">
          {STUDY.starters.map((label) => {
            const Icon = label === "Flashcards" ? Layers : label === "Quiz me" ? ListChecks : label === "Summary" ? FileText : BookOpen;
            return <span key={label} className="pdemo-starter" data-on={(label === "Flashcards" && stage >= 1) || undefined}><Icon size={14} /> {label}</span>;
          })}
        </div>
      </Greeting>
    );
  }
  return (
    <div className="pdemo-conversation">
      <div className="pdemo-thread">
        <div className="pdemo-userBlock">{notes}<p className="pdemo-user">{STUDY.request}</p></div>
        {stage === 2 ? <Thinking /> : (
          <div className="pdemo-assistant">
            <ModelTag name="Study" />
            <div className="pdemo-reply"><p>{STUDY.reply}</p></div>
            <Flashcards stage={stage} instant={instant} />
          </div>
        )}
      </div>
    </div>
  );
}

/* --- Build ---------------------------------------------------------------------------------------------------------------------- */

const BUILD_DELAYS = [900, typingTime(BUILD.request), 1200, 2600, 3200] as const;

function FocusTimer({ autoStart }: { autoStart: boolean }) {
  const [left, setLeft] = useState(25 * 60);
  const [running, setRunning] = useState(false);
  useEffect(() => { if (autoStart) setRunning(true); }, [autoStart]);
  useEffect(() => {
    if (!running || left === 0) return undefined;
    const id = window.setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => window.clearTimeout(id);
  }, [running, left]);
  const mm = String(Math.floor(left / 60)).padStart(2, "0");
  const ss = String(left % 60).padStart(2, "0");
  return (
    <div className="pdemo-timer">
      <p className="pdemo-timerLabel">Focus</p>
      <p className="pdemo-timerTime" aria-live="off">{mm}:{ss}</p>
      <div className="pdemo-timerButtons">
        <button type="button" onClick={() => setRunning((value) => !value)}>{running ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Start</>}</button>
        <button type="button" onClick={() => { setRunning(false); setLeft(25 * 60); }}><RotateCcw size={14} /> Reset</button>
      </div>
    </div>
  );
}

function BuildScene({ running, instant, onDone, onSent }: SceneProps) {
  const stage = useTimeline(BUILD_DELAYS, running, instant, onDone);
  const typed = useTyping(BUILD.request, running && stage === 1, instant || stage > 1);
  const [lines, setLines] = useState(instant ? BUILD.code.length : 0);
  const [tab, setTab] = useState<"code" | "preview">(instant ? "preview" : "code");
  const chosen = useRef(false);
  useEffect(() => { if (stage >= 2) onSent(); }, [stage, onSent]);
  useEffect(() => {
    if (instant) { setLines(BUILD.code.length); return undefined; }
    if (stage < 3 || lines >= BUILD.code.length || !running) return undefined;
    const id = window.setTimeout(() => setLines((value) => value + 1), 70);
    return () => window.clearTimeout(id);
  }, [stage, lines, running, instant]);
  useEffect(() => { if (stage >= 4 && !chosen.current) setTab("preview"); }, [stage]);
  if (stage < 2) {
    return (
      <Greeting scene="build">
        <Composer text={typed} model={BUILD.model} sending={stage === 1 && typed.length === BUILD.request.length} />
      </Greeting>
    );
  }
  const pick = (value: "code" | "preview") => { chosen.current = true; setTab(value); };
  return (
    <div className="pdemo-build">
      <div className="pdemo-buildChat">
        <p className="pdemo-user">{BUILD.request}</p>
        {stage === 2 ? <Thinking /> : (
          <div className="pdemo-assistant">
            <ModelTag name={BUILD.model} />
            <div className="pdemo-reply"><p>{BUILD.reply}</p></div>
          </div>
        )}
      </div>
      {stage >= 3 && (
        <div className="pdemo-project">
          <div className="pdemo-projectBar">
            <div className="pdemo-tabs" role="tablist" aria-label="Project view">
              <button type="button" role="tab" aria-selected={tab === "code"} onClick={() => pick("code")}><Code2 size={14} /> Code</button>
              <button type="button" role="tab" aria-selected={tab === "preview"} onClick={() => pick("preview")}><Play size={14} /> Preview</button>
            </div>
            <span className="pdemo-zip" title="Download is part of the real Build workspace"><Download size={14} /> ZIP</span>
          </div>
          {tab === "code" ? (
            <pre className="pdemo-code" aria-label={`${BUILD.file}, written by ${BUILD.model}`}>
              <span className="pdemo-file">{BUILD.file}</span>
              {BUILD.code.slice(0, lines).map((line, index) => <span key={index} className="pdemo-codeLine"><b>{index + 1}</b>{line || " "}</span>)}
            </pre>
          ) : (
            <div className="pdemo-preview">
              <span className="pdemo-previewUrl">Preview · isolated sandbox</span>
              <FocusTimer autoStart={stage >= 4 && !instant} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* --- Image ---------------------------------------------------------------------------------------------------------------------- */

const IMAGE_DELAYS = [800, typingTime(IMAGE.prompt), 2300] as const;

function ImageScene({ running, instant, onDone, onSent }: SceneProps) {
  const stage = useTimeline(IMAGE_DELAYS, running, instant, onDone);
  const typed = useTyping(IMAGE.prompt, running && stage === 1, instant || stage > 1);
  const [shape, setShape] = useState<(typeof IMAGE.shapes)[number]>("Landscape");
  const [look, setLook] = useState(0);
  const [developing, setDeveloping] = useState(false);
  useEffect(() => { if (stage >= 2) onSent(); }, [stage, onSent]);
  useEffect(() => {
    if (!developing) return undefined;
    const id = window.setTimeout(() => setDeveloping(false), instant ? 0 : 1100);
    return () => window.clearTimeout(id);
  }, [developing, instant]);
  const regenerate = (next: number) => { setLook(next); setDeveloping(true); };
  const shown = stage >= 3 && !developing;
  return (
    <div className="pdemo-image">
      <div className="pdemo-imageCard">
        <p className="pdemo-imagePrompt" data-empty={!typed || undefined}>{typed || GREETING.image}{stage === 1 && <span className="pdemo-caret" aria-hidden="true" />}</p>
        <div className="pdemo-imageTools">
          <div className="pdemo-segment" role="radiogroup" aria-label="Shape">
            {IMAGE.shapes.map((value) => (
              <button key={value} type="button" role="radio" aria-checked={shape === value} onClick={() => setShape(value)}>{value}</button>
            ))}
          </div>
          <div className="pdemo-segment" role="radiogroup" aria-label="Look">
            {IMAGE.styles.map((value, index) => (
              <button key={value} type="button" role="radio" aria-checked={look === index} disabled={stage < 3} onClick={() => regenerate(index)}>{value}</button>
            ))}
          </div>
          <button type="button" className="pdemo-generate" data-busy={(stage === 2 || developing) || undefined} disabled={stage < 3} onClick={() => regenerate(look)}>
            <ArrowUp size={14} /> {stage === 2 || developing ? "Generating" : "Generate"}
          </button>
        </div>
      </div>
      <div className="pdemo-gallery">
        {stage < 2 ? (
          <div className="pdemo-emptyGallery">
            <BuddyFigure buddy={DEFAULT_BUDDY} size={34} alive />
            <p>Your first image will develop here</p>
          </div>
        ) : (
          <figure className="pdemo-artwork" data-shape={shape.toLowerCase()} data-developed={shown || undefined}>
            <Lighthouse look={look} shape={shape} />
            {!shown && <span className="pdemo-develop">{BUDDY_NAME} is painting…</span>}
            {shown && <figcaption>{IMAGE.caption}</figcaption>}
          </figure>
        )}
      </div>
    </div>
  );
}

/* --- The frame ------------------------------------------------------------------------------------------------------------------ */

const SCENE_VIEWS: Record<SceneId, (props: SceneProps) => ReactNode> = { chat: ChatScene, study: StudyScene, build: BuildScene, image: ImageScene };
const SIDEBAR_ICONS: Record<string, typeof Search> = { Search, "Search builds": Search, Library, Memory: Brain, Chat: MessageSquare, Image: ImageIcon, Build: Code2 };
const NEXT_AFTER_MS = 3400;
const total = (delays: readonly number[]) => delays.reduce((sum, value) => sum + value, 0);
/** How long each scene plays before the tour moves on, for the meter under its tab. */
const SCENE_MS: Record<SceneId, number> = { chat: total(CHAT_DELAYS), study: total(STUDY_DELAYS), build: total(BUILD_DELAYS), image: total(IMAGE_DELAYS) };

type Tour = "touring" | "chosen" | "paused";

export default function ProductDemo() {
  const [scene, setScene] = useState<SceneId>("chat");
  const [run, setRun] = useState(0);
  const [tour, setTour] = useState<Tour>("touring");
  const [onScreen, setOnScreen] = useState(false);
  const [reduced, setReduced] = useState(reducedMotion);
  const [sent, setSent] = useState(false);
  const [finished, setFinished] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(media.matches);
    media.addEventListener("change", onChange);
    const seen = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.25 });
    if (rootRef.current) seen.observe(rootRef.current);
    return () => { media.removeEventListener("change", onChange); seen.disconnect(); };
  }, []);

  const show = useCallback((next: SceneId) => {
    setScene(next);
    setRun((value) => value + 1);
    setSent(false);
    setFinished(false);
  }, []);

  // Touring: a little while after a scene finishes, the next one starts. Only while the frame is on screen and motion is welcome.
  const touring = tour === "touring" && !reduced;
  useEffect(() => {
    if (!touring || !finished || !onScreen) return undefined;
    const id = window.setTimeout(() => {
      const at = SCENES.findIndex((item) => item.id === scene);
      show(SCENES[(at + 1) % SCENES.length].id);
    }, NEXT_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [touring, finished, onScreen, scene, show]);

  const choose = (next: SceneId) => {
    setTour((value) => (value === "paused" ? "paused" : "chosen"));
    show(next);
  };
  // A control inside a scene takes over from the tour, so a follow-up, a flashcard mark or a timer is not wiped by the next scene.
  const takeOver = () => setTour((value) => (value === "touring" ? "chosen" : value));
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const at = SCENES.findIndex((item) => item.id === scene);
    const next = SCENES[(at + (event.key === "ArrowRight" ? 1 : SCENES.length - 1)) % SCENES.length].id;
    choose(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-scene="${next}"]`)?.focus();
  };
  const toggleTour = () => {
    if (tour === "touring") setTour("paused");
    else {
      setTour("touring");
      if (finished && tour === "chosen") {
        const at = SCENES.findIndex((item) => item.id === scene);
        show(SCENES[(at + 1) % SCENES.length].id);
      }
    }
  };
  const onDone = useCallback(() => setFinished(true), []);
  const onSent = useCallback(() => setSent(true), []);

  const View = SCENE_VIEWS[scene];
  const side = SIDEBAR[scene];
  const top: SceneId = scene === "study" ? "chat" : scene;
  const running = onScreen && tour !== "paused";

  return (
    <section className="pdemo" ref={rootRef} aria-label="Product demo">
      <div className="pdemo-controls">
        <div className="pdemo-sceneTabs" role="tablist" aria-label="Preview a workspace" onKeyDown={onTabKey}>
          {SCENES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`demo-tab-${item.id}`}
              aria-controls="demo-panel"
              aria-selected={scene === item.id}
              tabIndex={scene === item.id ? 0 : -1}
              data-scene={item.id}
              onClick={() => choose(item.id)}
            >
              <span className="pdemo-sceneName">{item.label}</span>
              <span className="pdemo-sceneBlurb">{item.blurb}</span>
              {scene === item.id && touring && <span key={run} className="pdemo-sceneMeter" data-running={running || undefined} style={{ "--meter": `${SCENE_MS[item.id] + NEXT_AFTER_MS}ms` } as CSSProperties} aria-hidden="true" />}
            </button>
          ))}
        </div>
        {!reduced && (
          <button type="button" className="pdemo-tourButton" onClick={toggleTour} aria-label={tour === "touring" ? "Pause the preview" : tour === "paused" ? "Play the preview" : "Tour all four"}>
            {tour === "touring" ? <Pause size={15} /> : <Play size={15} />}
            <span>{tour === "touring" ? "Pause" : tour === "paused" ? "Play" : "Tour"}</span>
          </button>
        )}
      </div>

      <div className="pdemo-window" id="demo-panel" role="tabpanel" aria-labelledby={`demo-tab-${scene}`} aria-describedby="demo-note" data-scene={scene}>
        <aside className="pdemo-sidebar" aria-hidden="true">
          <div className="pdemo-brandRow">
            <span className="pdemo-brand"><img src="/brand/vibhavgpt-icon-64.png" width="20" height="20" alt="" draggable={false} />VibhavOS</span>
            <PanelLeft size={16} />
          </div>
          <span className="pdemo-primary"><SquarePen size={16} /> {side.primary}</span>
          {side.links.map((label) => {
            const Icon = SIDEBAR_ICONS[label] ?? Search;
            return <span key={label} className="pdemo-link"><Icon size={16} /> {label}</span>;
          })}
          <span className="pdemo-group">{side.group}</span>
          {sent && <span key={`${scene}-${run}`} className={`pdemo-item pdemo-itemNew`}>{SIDEBAR_NEW[scene]}</span>}
          {side.items.map((label) => <span key={label} className="pdemo-item">{label}</span>)}
          <span className="pdemo-account"><span className="pdemo-avatar">AS</span><span><b>Avery Sample</b><small>Plus plan</small></span></span>
        </aside>
        <div className="pdemo-main">
          <div className="pdemo-topBar">
            <span className="pdemo-menuIcon" aria-hidden="true"><Menu size={18} /></span>
            <span className="pdemo-switch" aria-hidden="true">
              {(["chat", "image", "build"] as const).map((id) => <span key={id} data-on={top === id || undefined}>{id === "chat" ? "Chat" : id === "image" ? "Image" : "Build"}</span>)}
            </span>
            <span className="pdemo-demoLabel" title={DEMO_NOTE}>{DEMO_LABEL}</span>
          </div>
          <div className="pdemo-stage" key={`${scene}-${run}`} onClickCapture={takeOver} onKeyDownCapture={takeOver}>
            <View running={running} instant={reduced} onDone={onDone} onSent={onSent} />
          </div>
        </div>
      </div>
      <p className="pdemo-note" id="demo-note">{DEMO_NOTE}</p>
    </section>
  );
}
