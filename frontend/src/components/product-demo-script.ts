// The scripted demo beside the signed-out entrance and the sign-in page (ProductDemo.tsx). Every word below is written here: the
// preview never calls a model, an API or anything paid. It plays like the workspace, and says plainly that it is a demo. Plain data.
// This is the preview the homepage showed before 2026-12-24, which vibhavthoota.dev still shows.

export const DEMO_LABEL = "Scripted demo";
export const DEMO_NOTE = "A scripted preview of the VibhavOS workspace. Nothing here calls a model; sign up to try the real thing.";

export type SceneId = "chat" | "study" | "build" | "image";

export const SCENES: readonly { id: SceneId; label: string; blurb: string }[] = [
  { id: "chat", label: "Chat", blurb: "Think things through" },
  { id: "study", label: "Study", blurb: "Turn notes into practice" },
  { id: "build", label: "Build", blurb: "Describe an app, preview it" },
  { id: "image", label: "Image", blurb: "From an idea to an image" },
];

/** The buddy's name in the preview: the default buddy, as a new account first meets it. */
export const BUDDY_NAME = "Vibhav";

export const SIDEBAR: Record<SceneId, { primary: string; links: readonly string[]; group: string; items: readonly string[] }> = {
  chat: { primary: "New chat", links: ["Search", "Library", "Memory"], group: "Your chats", items: ["Trip budget table", "Essay outline: tides"] },
  study: { primary: "New study session", links: ["Search"], group: "Study sessions", items: ["Cell biology review"] },
  build: { primary: "New build", links: ["Search builds", "Chat", "Image"], group: "Your builds", items: ["Recipe scaler"] },
  image: { primary: "New image", links: ["Chat", "Build"], group: "Image sessions", items: ["Paper-cut fox"] },
};

/** The thread each scene adds to the sidebar once its first message is sent. */
export const SIDEBAR_NEW: Record<SceneId, string> = {
  chat: "Io's volcanoes",
  study: "Jupiter's moons",
  build: "Focus timer",
  image: "Lighthouse at dusk",
};

export const GREETING: Record<SceneId, string> = {
  chat: "Where should we start?",
  study: "Paste your notes to begin.",
  build: "What are we building?",
  image: "Describe what you want to see",
};

export const CHAT = {
  model: "Lumen",
  question: "Why is Io the most volcanic place in the solar system?",
  answer: [
    "Tides. Io's orbit is slightly oval, so Jupiter squeezes it harder when Io swings close and relaxes its grip as it moves away. That constant flexing heats the inside by friction, like bending a paperclip back and forth.",
    "Europa and Ganymede keep tugging Io's orbit out of round, so the heating never stops. The result is hundreds of active volcanoes.",
  ],
  followUps: [
    {
      question: "How hot is Io's lava?",
      answer: ["Some eruptions are estimated at 1,300 °C or more, hotter than most lava on Earth today. Spacecraft see them from orbit as bright spots in infrared."],
    },
    {
      question: "Does Europa get heated the same way?",
      answer: ["Yes, but more gently. Europa flexes less than Io, and that heat is thought to keep a salty ocean liquid beneath its ice shell."],
    },
  ],
} as const;

export const STUDY = {
  notes: "Jupiter's moons.pdf",
  starters: ["Explain a topic", "Flashcards", "Quiz me", "Summary"],
  request: "Make flashcards from my notes",
  reply: "Here are four cards from your notes. Flip each one, then mark whether you know it.",
  cards: [
    { front: "Which moon is heated most by tidal flexing?", back: "Io. Jupiter's pull flexes it on every orbit." },
    { front: "Which moon is the largest in the solar system?", back: "Ganymede. It is even larger than Mercury." },
    { front: "Which moon is thought to hide an ocean under its ice?", back: "Europa, beneath an ice shell several kilometres thick." },
    { front: "Which Galilean moon is the most heavily cratered?", back: "Callisto. Its surface has barely changed in billions of years." },
  ],
} as const;

export const BUILD = {
  model: "Tecton",
  request: "Build a 25-minute focus timer with Start and Reset buttons.",
  reply: "Here is a focus timer. Start counts down from 25:00, Reset puts it back. Try it in Preview.",
  file: "App.jsx",
  code: [
    "import { useEffect, useState } from \"react\";",
    "",
    "export default function App() {",
    "  const [left, setLeft] = useState(25 * 60);",
    "  const [running, setRunning] = useState(false);",
    "",
    "  useEffect(() => {",
    "    if (!running || left === 0) return;",
    "    const id = setTimeout(() => setLeft(left - 1), 1000);",
    "    return () => clearTimeout(id);",
    "  }, [running, left]);",
    "",
    "  const mm = String(Math.floor(left / 60)).padStart(2, \"0\");",
    "  const ss = String(left % 60).padStart(2, \"0\");",
    "  return (",
    "    <main className=\"timer\">",
    "      <h1>{mm}:{ss}</h1>",
    "      <button onClick={() => setRunning(!running)}>",
    "        {running ? \"Pause\" : \"Start\"}",
    "      </button>",
    "      <button onClick={() => { setRunning(false); setLeft(25 * 60); }}>",
    "        Reset",
    "      </button>",
    "    </main>",
    "  );",
    "}",
  ],
} as const;

export const IMAGE = {
  prompt: "A lighthouse on a sea cliff at dusk, soft watercolour",
  shapes: ["Square", "Portrait", "Landscape"] as const,
  styles: ["Dusk", "Night", "Dawn"] as const,
  caption: "Drawn in the browser for this demo. The real Image workspace creates a new picture from your words.",
} as const;
