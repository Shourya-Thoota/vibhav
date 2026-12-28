import { useState } from "react";
import { PUBLIC_PAGES, pricingFaqFor } from "../public-pages.js";
import { useCreditsMode } from "../credits-runtime.js";
import { FAQ_CHEVRON, faqIds } from "../faq-accordion.js";
import "../public-pages.css";
import { EmailText } from "./EmailText.jsx";

// "Frequently asked questions" as the shared accordion (faq-accordion.js): the same structure and classes the static pages carry, every answer
// closed at first, each question a button that opens and closes its own answer, several open at once. The answers are always rendered.
export function PublicFaq({ path }) {
  // The pricing answers follow the credits wording the server is enforcing (see credits-runtime.js).
  const creditsMode = useCreditsMode();
  const faq = path === "/pricing" ? pricingFaqFor(creditsMode) : PUBLIC_PAGES[path].faq;
  const [open, setOpen] = useState(() => new Set());
  const toggle = (index) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(index)) next.delete(index); else next.add(index);
    return next;
  });
  return (
    <section className="public-faq" aria-labelledby="public-faq-title">
      <h2 id="public-faq-title">Frequently asked questions</h2>
      {faq.map(([question, answer], index) => {
        const ids = faqIds(index);
        const expanded = open.has(index);
        return (
          <div key={question} className="public-faq__item" data-open={expanded ? "" : undefined}>
            <h3>
              <button type="button" className="public-faq__question" id={ids.question} aria-expanded={expanded} aria-controls={ids.answer} onClick={() => toggle(index)}>
                <span>{question}</span>
                <span className="public-faq__chevron" aria-hidden="true" dangerouslySetInnerHTML={{ __html: FAQ_CHEVRON }} />
              </button>
            </h3>
            <div className="public-faq__answer" id={ids.answer} role="region" aria-labelledby={ids.question}>
              <div><p><EmailText text={answer} /></p></div>
            </div>
          </div>
        );
      })}
      <p className="public-operator"><a href="mailto:support@vibhavgpt.com">Contact support</a>.</p>
    </section>
  );
}
