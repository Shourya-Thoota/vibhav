import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import "../writing-tools.css";

// Writing Tools in Study mode: Clever AI's Detector, embedded
// as sandboxed frames with their own attribution showing. Clever's loader
// script is never run on this page; the one thing it does that the frames
// need, reporting the widget's height so nothing is clipped, is handled here.
export const WIDGET_ORIGIN = "https://widgets.cleverhumanizer.ai";
export const WIDGETS = [
  { tab: "detector", id: "95f9d2d141d74ec580880c266b813f7b", title: "AI Detector", summary: "Results are estimates. They cannot establish authorship or prove academic misconduct." },
];
export const embedUrl = (id) => `${WIDGET_ORIGIN}/embed/${id}?theme=light`;
const INITIAL_HEIGHT = 600;

function WidgetFrame({ widget, visible }) {
  const frame = useRef(null);
  const [height, setHeight] = useState(INITIAL_HEIGHT);
  useEffect(() => {
    const node = frame.current;
    if (!node) return undefined;
    // A random channel per frame, so only this frame's messages are accepted.
    const channel = Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, "0")).join("");
    const init = () => node.contentWindow?.postMessage({ type: "clever:init", channel, scheme: "light" }, WIDGET_ORIGIN);
    const receive = (event) => {
      if (event.source !== node.contentWindow || event.origin !== WIDGET_ORIGIN || event.data?.channel !== channel || event.data?.type !== "clever:resize") return;
      const next = event.data.height;
      if (Number.isFinite(next) && next >= 100 && next <= 20000) setHeight(next);
    };
    node.addEventListener("load", init);
    window.addEventListener("message", receive);
    return () => {
      node.removeEventListener("load", init);
      window.removeEventListener("message", receive);
    };
  }, []);
  // Both frames stay mounted; the hidden one is only display:none, so
  // switching tabs never reloads a frame or loses what was typed in it.
  return (
    <div className="writing-tools-widget-wrapper" style={{ display: visible ? "block" : "none" }} data-tab={widget.tab}>
      <iframe
        ref={frame}
        src={embedUrl(widget.id)}
        title={widget.title}
        loading="lazy"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
        allow="clipboard-write"
        referrerPolicy="origin"
        style={{ width: "100%", height: `${height}px`, border: "none", display: "block" }}
      />
    </div>
  );
}

export default function StudyWritingTools({ onBack }) {
  const tab = "detector";
  const active = WIDGETS.find((widget) => widget.tab === tab) ?? WIDGETS[0];
  // Until a tool's frame has loaded, a line above its card says so, rather
  // than leaving a blank card with no explanation.
  const section = useRef(null);
  const [loaded, setLoaded] = useState(() => new Set());
  useEffect(() => {
    const cleanups = [...(section.current?.querySelectorAll(".writing-tools-widget-wrapper") ?? [])].map((wrapper) => {
      const frame = wrapper.querySelector("iframe");
      const onLoad = () => setLoaded((current) => (current.has(wrapper.dataset.tab) ? current : new Set(current).add(wrapper.dataset.tab)));
      frame?.addEventListener("load", onLoad);
      return () => frame?.removeEventListener("load", onLoad);
    });
    return () => cleanups.forEach((cleanup) => cleanup());
  }, []);
  return (
    <section ref={section} className="writing-tools" aria-label="Writing Tools">
      <header className="writing-tools__bar">
        {onBack && <button type="button" className="btn btn--secondary writing-tools__back" onClick={onBack} aria-label="Close Writing tools"><X size={15} aria-hidden="true" />Close</button>}
      </header>
      <div className="writing-tools__head">
        <h2>{active.title}</h2>
        <p>{active.summary}</p>
      </div>
      {!loaded.has(tab) && <p className="writing-tools__loading" role="status"><span className="vg-loader vg-loader--inline" aria-hidden="true" />Loading the {active.title}…</p>}
      {WIDGETS.map((widget) => <WidgetFrame key={widget.tab} widget={widget} visible={tab === widget.tab} />)}
      <p className="writing-tools__notice">Writing tools run via Clever AI. Text processed through these tools is handled according to provider guidelines and does not affect your VibhavOS chat history.</p>
    </section>
  );
}
