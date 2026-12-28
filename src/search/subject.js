// A student's current score and schedule describe their constraints. Using
// either as a match result sends the search to sports websites.
const EXAM = /\b(?:psat|lsat|mcat|gmat|gre|toefl|ielts|exams?|midterms?|practice tests?|test prep|college board|standardized tests?|test scores?|act (?:test|exam|prep|scores?))\b/i;
const COURSEWORK = /\b(?:homework|coursework|schoolwork|grades?|gpa|test prep|quizzes|study (?:plan|schedule|time|routine|timetable)|study for|studying for)\b/i;
const PLAN = /\b(?:plan(?:ning)?|schedule|organize|prioriti[sz]e|budget|allocate|divide|manage|balance|split|spend|time management|timetable|prepar(?:e|ing|ation)|prep|improve|raise|study|studying|pacing)\b/i;
const EXAM_FACT = /\b(?:registration|deadlines?|(?:test|exam|sat) dates?|score (?:release|reports?|dates?)|when (?:is|are|will) (?:the )?(?:next )?(?:sat|exam|test|scores?)|come out|requirements?|fees?|polic(?:y|ies)|test centers?|accommodations|percentiles?|cutoffs?|new rules|how long is|how many (?:minutes|questions|sections))\b/i;

export function examTopic(text) {
  if (EXAM.test(text)) return true;
  // "Sat" can also mean Saturday, e.g. "Lakers vs Celtics score on Sat".
  if (!/\bsat\b/i.test(text)) return false;
  if (/\b(?:prep|study|studying|college|math|reading|percentile|practice test)\b/i.test(text)) return true;
  return !/\b(?:nba|nfl|mlb|nhl|vs|football|soccer|game|match|kickoff|league|train|flight|bus|news|weather)\b/i.test(text);
}

export function asksForWeb(text) {
  if (/^(?:please\s+)?(?:search(?: for)?|google|browse for|find online|research online)\s+(?!my\b|our\b|this file\b|this document\b)\S/i.test(text)) return true;
  return /\b(?:(?:search|browse|check|use|look on) (?:the )?(?:web|internet)|(?:search|check|verify|look|find) (?:it |this |that )?online|web search|look (?:it |this |that )?up|(?:find|cite|provide) (?:official |reliable )?sources?)\b/i.test(text);
}

export function needsExamFacts(text) {
  return examTopic(text) && (EXAM_FACT.test(text) || /\b(?:latest (?:sat|exam|changes|rules|dates|requirements)|official (?:sat|exam|guidance|rules|schedule|sources?|dates?)|college board (?:says?|lists?|announced|website))\b/i.test(text));
}

export function planningAdvice(text) {
  if (asksForWeb(text) || needsExamFacts(text)) return false;
  if (/\b(?:plan|manage|organize|budget|split|allocate|divide|spend) (?:my |our |the )?time\b/i.test(text)) return true;
  return (examTopic(text) || COURSEWORK.test(text)) && PLAN.test(text);
}

// Both the chat planner and the provider must agree before applying match
// filters. "Today", "schedule", "result" and "score" occur in many domains.
export function sportsContext(text) {
  if (examTopic(text) || planningAdvice(text)) return false;
  if (/\b(?:sports?|football|basketball|baseball|hockey|soccer|cricket|tennis|golf|racing|formula\s*1|f1|nfl|nba|wnba|mlb|nhl|mls|epl|prem(?:ier)? league|serie a|la liga|bundesliga|ligue 1|champions league|ncaa|ufc|mma|boxing|olympics?|lakers|yankees|liverpool|celtics|real madrid|barcelona|inter milan|ac milan|touchdowns?|kickoff|scoreboard|playoffs?)\b/i.test(text)) return true;
  if (/\b(?:election|votes?|presidency|awards?|nobel|oscars?|grammys?|emmys?|best picture|debate|lawsuit|credit|fico|video games?|steam|gaming|releases?|benchmarks?|diagnostic|lab results?|lottery|polls?|survey)\b/i.test(text)) return false;
  return /\b(?:fixtures?|final score|live scores?|did .{1,65} win)\b/i.test(text) ||
    (/\b(?:matches|match|games?|vs\.?)\b/i.test(text) && /\b(?:scores?|results?|won|winning|winner|kickoff|played|standings?)\b/i.test(text));
}
