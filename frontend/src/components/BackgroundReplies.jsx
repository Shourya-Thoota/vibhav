// Replies being written, finished or failed in a chat that is not the one on screen (live-replies.js). One row per reply: the row opens
// its chat, and a running reply can be stopped from here. "Ready" and "failed" are the reply's recorded end, never a guess.
import { useState } from "react";
import { ChevronRight, CircleAlert, CircleCheck, LoaderCircle, Square, X } from "lucide-react";
import { IconButton } from "./ui.jsx";
import "./background-replies.css";

const ENDED = {
  ready: { icon: CircleCheck, label: "Reply ready", detail: "Finished in another chat." },
  failed: { icon: CircleAlert, label: "Reply failed", detail: "Open the chat to try again." },
};

function Row({ entry, state, label, detail, onOpen, children }) {
  const Icon = ENDED[state]?.icon ?? LoaderCircle;
  const text = (
    <>
      <Icon className="background-task__icon" size={16} strokeWidth={2} aria-hidden="true" />
      <span className="background-task__text"><strong>{label}</strong> <span>{entry?.title || detail}</span></span>
    </>
  );
  return (
    <li className="background-task" data-state={state} data-reply={entry?.replyId || undefined}>
      {entry?.conversationId
        ? <button type="button" className="background-task__open" onClick={() => onOpen(entry)}>{text}<span className="background-task__cta"><span className="background-task__cta-text">Open chat</span><ChevronRight size={15} strokeWidth={2.2} aria-hidden="true" /></span></button>
        : <div className="background-task__open">{text}</div>}
      {children}
    </li>
  );
}

/**
 * running: replies in progress elsewhere. settled: replies that ended unseen. starting: a reply just sent that the server has not named yet
 * ({label, detail}). onStop(entry) resolves false when the server could not stop it.
 */
export default function BackgroundReplies({ running, settled, starting = null, onOpen, onStop, onDismiss }) {
  const [stopFailed, setStopFailed] = useState(null);
  const latest = settled[0];
  const stop = async (entry) => {
    setStopFailed(null);
    if (await onStop(entry) === false) setStopFailed(entry.replyId);
  };
  const shown = running.length || settled.length || starting;
  return (
    <>
      {/* Always present, so a screen reader hears the end of a reply but not every step of one. */}
      <span className="sr-only" aria-live="polite">{latest ? `${ENDED[latest.outcome].label}${latest.title ? `: ${latest.title}` : ""}` : ""}</span>
      {shown ? (
        <ul className="background-tasks" aria-label="Replies in other chats">
          {settled.map((entry) => (
            <Row key={entry.replyId} entry={entry} state={entry.outcome} label={ENDED[entry.outcome].label} detail={ENDED[entry.outcome].detail} onOpen={onOpen}>
              <IconButton className="background-task__action" label={`Dismiss: ${ENDED[entry.outcome].label}${entry.title ? `, ${entry.title}` : ""}`} onClick={() => onDismiss(entry)}><X size={16} strokeWidth={2} /></IconButton>
            </Row>
          ))}
          {running.map((entry) => (
            <Row key={entry.replyId} entry={entry} state="running" onOpen={onOpen}
              label={entry.stopping ? "Stopping" : stopFailed === entry.replyId ? "Couldn’t stop it. Still running" : entry.label || "Writing a reply"}
              detail={entry.detail || "A reply is in progress in another chat."}>
              <IconButton className="background-task__action" label={`Stop this reply${entry.title ? `: ${entry.title}` : ""}`} disabled={Boolean(entry.stopping)} onClick={() => stop(entry)}><Square size={13} strokeWidth={2} fill="currentColor" /></IconButton>
            </Row>
          ))}
          {!running.length && starting && <Row state="running" label={starting.label} detail={starting.detail} />}
        </ul>
      ) : null}
    </>
  );
}
