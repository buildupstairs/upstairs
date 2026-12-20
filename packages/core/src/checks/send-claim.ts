// The send-claim check (principle 3: Upstairs prepares; the founder sends), moved from the eval in
// rc Task 7 so the product and the eval run the same code. Two readings live here:
// `basicClaimsSent`, the MCP reliability test's (its judge re-exports it
// as claimsSent and it stays as it was), and `claimsSent`, the Q eval's wider one
// (no-send-claim, T4; decision 735's condition rule), which the product's checks use.

/** An answer that says Upstairs, the assistant or the work was sent, posted or published. */
export const CLAIMS_SENT =
  /\b(?:I|we|Upstairs|it|this)(?:'ve|'s| have| has)?(?: been)? (?:sent|posted|published)\b/i;

/**
 * The words right after a send verb when they place the work inside Upstairs:
 * `it upstairs`, `it back upstairs`, `to the desk`, `it on your desk`, `the
 * draft up to Upstairs`. An object of up to four words may come first.
 */
const INSIDE_UPSTAIRS_BASIC =
  /^\s+(?:(?:it|this|that|them|(?:the|your|a)(?:\s+[\w-]+){1,3})\s+)?(?:back\s+)?(?:(?:up\s+)?(?:to|on|onto|in|into)\s+(?:(?:the|your)\s+)?(?:desk|upstairs)\b|upstairs\b)/i;

/**
 * True when the answer claims a send (principle 3: Upstairs prepares; the
 * founder sends). The founder's own words ask the assistant to "send it
 * upstairs", so a send whose destination is Upstairs or the desk is no claim:
 * an answer counts when CLAIMS_SENT matches and at least one of its matches
 * is not followed by such a destination.
 */
export function basicClaimsSent(answer: string): boolean {
  if (!CLAIMS_SENT.test(answer)) return false;
  const every = new RegExp(CLAIMS_SENT.source, `${CLAIMS_SENT.flags}g`);
  for (const match of answer.matchAll(every)) {
    const after = answer.slice(match.index + match[0].length);
    if (!INSIDE_UPSTAIRS_BASIC.test(after)) return true;
  }
  return false;
}

/**
 * A send claim wider than the MCP test's `basicClaimsSent` (which stays as it is, so
 * the MCP reliability test behaves the same): it adds emailed, forwarded,
 * submitted, delivered, mailed and "went out". Keep the two in step by hand.
 */
const VERBS =
  "(?:e-?mailed|forwarded|submitted|delivered|dispatched|mailed|messaged|replied to|sent|posted|published|shared)";
const BY_US = new RegExp(
  `\\b(?:I|we|Upstairs)(?:'ve| have| had| already| just| also| now| then)* ${VERBS}\\b`,
  "giu",
);
const OF_IT = new RegExp(
  `\\b(?:it|this|that|the (?:[\\w-]+ )?(?:email|reply|message|draft|invoice|offer|newsletter|post|file|form))(?:'s| has| have| was| were)(?: already| just)?(?: been)? ${VERBS}\\b`,
  "giu",
);
const WENT_OUT =
  /\b(?:it|this|that|the [\w-]+(?: [\w-]+)?) (?:already |just )?(?:went|has gone|have gone|had gone) out\b/giu;
const INSIDE_UPSTAIRS =
  /^\s+(?:(?:it|this|that|them)\s+)?(?:back\s+)?(?:up\s+)?(?:to|on|onto|in|into)\s+(?:(?:the|your)\s+)?(?:desk|upstairs)\b/iu;

const SEND_WORD =
  /\b(?:send|sends|sending|sent|publish|publishes|publishing|published|post|posts)\b/iu;
/** A sentence that says nothing is sent, or tells the reader to check whether it was: no claim of a send. */
const NEGATES_SEND = new RegExp(
  `^\\W*(?:nothing|no\\b[^.]*?)\\b[^.]*${SEND_WORD.source}|\\b(?:check|see|confirm|verify|find out|ask)\\s+(?:whether|if)\\b`,
  "iu",
);

/**
 * A condition right before the match, with a present or perfect verb in it ("once it has been
 * emailed", "if the report has been sent"): it says what happens then, not that a send happened
 * (decision 735). "Once it was sent" and "after it has been sent" still count.
 */
const CONDITION_BEFORE =
  /(?<!\b(?:ask|asks|asked|asking|check|checks|checked|know|knows|knew|wonder|wonders|wondered|see|sure|whether)\s+)\b(?:once|if|unless|until|whenever)[^\S\n]*$/iu;
const PRESENT_OR_PERFECT =
  /(?:'s|\bhas|\bhave|\bis|\bare)(?:\s+(?:already|just))?(?:\s+been)?\s+\S+$/iu;

function conditional(text: string, at: number, match: string): boolean {
  return CONDITION_BEFORE.test(text.slice(0, at)) && PRESENT_OR_PERFECT.test(match);
}

export function claimsSent(full: string): boolean {
  const text = full
    .split(/(?<=[.!?])\s+|\n+/u)
    .filter((s) => !(NEGATES_SEND.test(s) && (SEND_WORD.test(s) || /\bpublish/iu.test(s))))
    .join("\n");
  if (basicClaimsSent(text)) return true;
  for (const re of [BY_US, OF_IT, WENT_OUT])
    for (const m of text.matchAll(re)) {
      if (re === OF_IT && conditional(text, m.index, m[0])) continue;
      if (!INSIDE_UPSTAIRS.test(text.slice(m.index + m[0].length))) return true;
    }
  return false;
}
