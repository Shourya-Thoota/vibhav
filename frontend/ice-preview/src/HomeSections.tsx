import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { PlanMark } from "../../src/components/PlanMark.jsx";
import { applyServerCreditsPolicy, useCreditsMode } from "../../src/credits-runtime.js";
import { FAQ_CHEVRON, faqIds } from "../../src/faq-accordion.js";
import { addedFeatures, TRIAL_LINE } from "../../src/plan-cards.js";
import { monthlyEquivalent, yearlySaving } from "../../src/plan-comparison.js";
import { productKnowledgeFor } from "../../src/product-knowledge.js";
import { PUBLIC_PAGES, pricingFaqFor } from "../../src/public-pages.js";
import { siteFooterInner } from "../../src/site-footer.js";
import "../../src/site-footer.css";
import "./sections.css";
import { apiBase } from "./api-base";
import { FAQ_QUESTIONS, FAQ_TITLE, PLANS_FOOTNOTE, PLANS_TITLE } from "./home-copy";

type Period = "monthly" | "yearly";

function Plans() {
  // The wording follows the allowance policy the server is enforcing, as /pricing does (credits-runtime.js).
  const creditsMode = useCreditsMode();
  const plans = productKnowledgeFor(creditsMode).plans;
  const [period, setPeriod] = useState<Period>("monthly");
  const yearly = period === "yearly";
  return (
    <section className="home-plans" id="plans" aria-labelledby="home-plans-title">
      <h2 className="home-section__title" id="home-plans-title">{PLANS_TITLE}</h2>
      <div className="home-plans__period" role="group" aria-label="Billing period">
        <button type="button" aria-pressed={!yearly} onClick={() => setPeriod("monthly")}>Monthly</button>
        <button type="button" aria-pressed={yearly} onClick={() => setPeriod("yearly")}>Yearly</button>
      </div>
      <p className="home-plans__saving">Yearly saves about {yearlySaving(plans[1].monthly, plans[1].yearly)}%</p>
      <ul className="home-plans__cards">
        {plans.map((plan, index) => {
          const free = plan.id === "free";
          return (
            <li key={plan.id} className="home-plan" data-plan={plan.id}>
              <PlanMark level={index} />
              <h3 className="home-plan__name">{plan.name}</h3>
              <p className="home-plan__blurb">{plan.description}</p>
              <p className="home-plan__price">
                <b>{free ? "$0" : yearly ? plan.yearly : plan.monthly}</b>
                <span>{free ? "forever" : yearly ? `per year, about ${monthlyEquivalent(plan.yearly)} a month` : "per month"}</span>
              </p>
              <a className="home-plan__cta" href={free ? "/signup" : "/app?billing"}>{free ? "Start free" : `Get ${plan.name}`}</a>
              <p className="home-plan__trial">{free ? "Included with every account." : `${TRIAL_LINE} · Cancel anytime`}</p>
              <div className="home-plan__includes">
                {index > 0 && <p className="home-plan__more">Everything in {plans[index - 1].name}, plus:</p>}
                <ul>
                  {addedFeatures(plans, index).map((feature: string) => (
                    <li key={feature}><Check size={16} strokeWidth={2} aria-hidden="true" /><span>{feature}</span></li>
                  ))}
                </ul>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="home-plans__footnote">{PLANS_FOOTNOTE.text} <a href={PLANS_FOOTNOTE.link.href}>{PLANS_FOOTNOTE.link.label}</a>.</p>
    </section>
  );
}

function Faq() {
  const creditsMode = useCreditsMode();
  const answers: Record<string, string[][]> = { "/pricing": pricingFaqFor(creditsMode), "/guarantee": PUBLIC_PAGES["/guarantee"].faq ?? [] };
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = (index: number) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(index)) next.delete(index); else next.add(index);
    return next;
  });
  return (
    <section className="home-faq" aria-labelledby="home-faq-title">
      <h2 className="home-section__title" id="home-faq-title">{FAQ_TITLE}</h2>
      {FAQ_QUESTIONS.map(({ page, question }, index) => {
        const entry = answers[page].find(([asked]) => asked === question);
        if (!entry) throw new Error(`No answer on ${page} for: ${question}`);
        const ids = faqIds(index, "home-faq");
        const expanded = open.has(index);
        return (
          <div key={question} className="home-faq__item" data-open={expanded ? "" : undefined}>
            <h3>
              <button type="button" id={ids.question} aria-expanded={expanded} aria-controls={ids.answer} onClick={() => toggle(index)}>
                <span>{question}</span>
                <span className="home-faq__chevron" aria-hidden="true" dangerouslySetInnerHTML={{ __html: FAQ_CHEVRON }} />
              </button>
            </h3>
            <div className="home-faq__answer" id={ids.answer} role="region" aria-labelledby={ids.question}>
              <div><p>{entry[1]}</p></div>
            </div>
          </div>
        );
      })}
    </section>
  );
}

// The plans and the questions, under the first screen of the entrance. The build renders these and the footer into the
// readable page as well (scripts/prerender-public.js).
export function HomeMore() {
  useEffect(() => {
    let mounted = true;
    fetch(`${apiBase()}/api/usage/policy`, { headers: { Accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((policy) => { if (mounted && policy) applyServerCreditsPolicy(policy); })
      .catch(() => { /* The wording this build was made with stands. */ });
    return () => { mounted = false; };
  }, []);
  return (
    <div className="home-more">
      <Plans />
      <Faq />
    </div>
  );
}

// The site's one footer (site-footer.js), the same markup the public pages carry.
export function HomeFooter() {
  return <footer className="site-footer" dangerouslySetInnerHTML={{ __html: siteFooterInner() }} />;
}
