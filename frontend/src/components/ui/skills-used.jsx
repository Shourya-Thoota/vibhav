import "./skills-used.css";
import { skillsUsedView } from "../../skills-used.js";

// A selection report proves the instructions reached the request. It cannot establish that the answer followed them.
function UsedLine({ view }) {
  return (
    <p className="skills-used__line">
      <span className="skills-used__label">{view.used.length === 1 ? "Skill loaded" : "Skills loaded"}</span>
      {view.used.map((entry, index) => (
        <span key={index} className="skills-used__chip" title={entry.how === "picked" ? "You picked this skill" : entry.how === "matched" ? "Matched to your message" : undefined}>
          <span aria-hidden="true" className="skills-used__mark">/</span>
          {entry.name}
          {entry.how === "matched" ? <span className="skills-used__how">matched</span> : null}
        </span>
      ))}
    </p>
  );
}

export function SkillsUsed({ steps, skills }) {
  const view = skillsUsedView({ steps, skills });
  if (!view) return null;
  return (
    <div className="skills-used" data-testid="skills-used">
      {view.used.length ? <UsedLine view={view} /> : null}
      {view.skipped.length ? (
        <p className="skills-used__line skills-used__line--skipped" role="note">
          <span className="skills-used__label">Not used</span>
          {view.skipped.map((entry) => <span key={entry.name} className="skills-used__skipped">{entry.name} ({entry.reason})</span>)}
        </p>
      ) : null}
    </div>
  );
}
