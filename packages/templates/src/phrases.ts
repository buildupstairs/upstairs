// Principles 3 and 4: the agent prepares, and the founder publishes, sends, posts, merges,
// deploys, ships, releases, replies, responds, emails, mails, messages, contacts, reaches out,
// invites, notifies, pushes, pays, spends, buys, charges, refunds, submits, tweets, announces,
// uploads, launches, schedules and goes live. A goal or a job names that step only through one
// of these phrases, word for word; the last three use "post" as a noun.
// OUTWARD takes a prefix (re, cross, auto, pre, co, over, under) and matches the stems that
// collide with ordinary words (sentences, Postgres, payroll, responses, the mailing list) only
// as verb forms. Nouns such as "release notes" and the idiom "pay attention" (pay, pays,
// paying or paid, one optional adjective such as close or special, then "attention") are exempt. "Schedule" and "Share" as the first
// word of a sentence, in any case, are the imperative of a goal and refused; inside a sentence
// "schedule" passes as a noun.
// Known gaps, which the founder covers by reading the proposal: "share" inside a sentence and
// "answer" pass, because the templates use them for the founder's own step ("every customer
// question you share", "a clear answer for each"), and so does an outward step worded with
// verbs that are not on the list.
// The templates test holds every template to it, and the interview holds every goal and job
// a model fits to it (call 263).

/** The only phrases in a goal or a job that may use an outward word. */
export const FOUNDER_PHRASES: readonly string[] = Object.freeze([
  "ready for you to merge",
  "ready for you to publish",
  "for you to send",
  "before it merges",
  "leaves publishing to you",
  "You send the replies",
  "You publish.",
  "Prepares launch posts and replies",
  "drafts a post for each",
  "Prepare three posts",
]);

/**
 * An outward verb, in any form, with an optional prefix (re, cross, auto, pre, co, over or
 * under): "ships", "replied", "e-mailed", "paid", "reposts", "re-send", "prepay", "overspends",
 * "bought", "contacted", "reaches out", "messaged", "invites", "notified", "scheduled".
 * Publish, send, deploy and e-mail match with any ending. The other stems match only their verb
 * forms at the word end, so "sentences", "Postgres", "postpone", "payroll", "payments",
 * "pushback", "responses", "messaging", "mailing" and "invitation" pass, and "present" is no
 * prefixed "sent". Launch matches only as "launches", "launched" and "launching", schedule only
 * as "schedules" and "scheduled", and reach only before "out": the base words pass as nouns.
 * Going live is go, make, get or put in any form, then up to three words of one sentence (no
 * ".", ";", ":", "!", "?" or "," inside them), then "live": "goes live", "make live", "gets the
 * page live", "Makes the articles live", but not "Makes the guides. Live chat goes to you."
 * "Schedule" and "Share" match as the first word of a sentence only, as in "Share two articles
 * on LinkedIn this week."
 */
export const OUTWARD = new RegExp(
  String.raw`\b(?!pre-?sent\b)(?:(?:re|cross|auto|pre|co|over|under)-?)?(?:` +
    String.raw`(?:publish|send|deploy|e-?mail)\w*` +
    String.raw`|(?:sent|spent|bought|paid)\b` +
    String.raw`|(?:post|pay|push|refund|tweet|upload|buy|spend|contact|respond)(?:s|es|ed|ing)?\b` +
    String.raw`|(?:mail|mails|mailed|message|messages|messaged)\b` +
    String.raw`|(?:ship(?:s|ped|ping)?|submit(?:s|ted|ting)?)\b` +
    String.raw`|(?:merg|releas|purchas|charg|announc|invit)(?:e|es|ed|ing)\b` +
    String.raw`|(?:repl|notif)(?:y|ies|ied|ying)\b` +
    String.raw`|launch(?:es|ed|ing)\b` +
    String.raw`|schedul(?:es|ed)\b` +
    String.raw`|reach(?:es|ed|ing)?[\s-]+out\b` +
    String.raw`)|\b(?:go|goes|going|went|gone|make|makes|making|made|get|gets|getting|got|put|puts|putting)` +
    String.raw`(?:[\s-]+[^\s.;:!?,-]+){0,3}?[\s-]+live\b` +
    String.raw`|(?<=^\s*|[.!?]\s+|[\r\n]\s*)(?:schedule|share)\b`,
  "i",
);

/** Noun phrases that name a document, not a step: "release notes", "blog posts". */
const NOUN_PHRASES = /\b(?:release notes?|press releases?|blog posts?|social posts?)\b/gi;

/** The idiom "pays close attention", which is no payment: "paid attention", "pay special attention". */
const PAY_ATTENTION =
  /\b(?:pay|pays|paying|paid)\s+(?:(?:close|closer|special|careful|extra|particular|more|full|little)\s+)?attention\b/gi;

/** The phrases of FOUNDER_PHRASES the text holds word for word, in the list's order. */
export function founderPhrases(text: string): string[] {
  return FOUNDER_PHRASES.filter((phrase) => text.includes(phrase));
}

/**
 * True when the text, with every phrase of FOUNDER_PHRASES taken out, holds no outward word.
 * The exempt noun phrases such as "release notes" and the idiom "pay attention" are blanked first, then each phrase. Both are
 * replaced by a space, so the words around them cannot join into a stem or an exempt noun.
 */
export function leavesSendingToFounder(text: string): boolean {
  const rest = FOUNDER_PHRASES.reduce(
    (left, phrase) => left.split(phrase).join(" "),
    text.replace(NOUN_PHRASES, " ").replace(PAY_ATTENTION, " "),
  );
  return !OUTWARD.test(rest);
}
