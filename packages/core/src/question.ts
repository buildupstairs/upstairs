import type { Decision } from "./decisions.ts";
import { cardOptions, type DeskCard } from "./desk.ts";

// An answer is always read with its question (the founder, 2026-12-24). A choice on a decision
// card is saved as the option's words alone, and the question stays on the card, so every reader
// joins the two when it reads: the MCP tools, the briefs, the generated files, the terminal and
// the Desk. Nothing is written differently: decisions.md, desk.md, the database and the sync wire
// hold what they held, because an older upstairs refuses a file with a field it does not know.

/** The source of a choice on a card. `upstairs desk D4` is a confirmed report, not a card. */
const CHOICE = /^upstairs desk ([PGRC][0-9]{2,})$/;

/** The code of the card a decision was chosen on, or undefined for any other decision. */
export function chosenOn(decision: Pick<Decision, "source">): string | undefined {
  return CHOICE.exec(decision.source)?.[1];
}

/** What the join reads of a card. */
export type QuestionCard = Pick<DeskCard, "code" | "kind" | "status" | "title" | "text">;

/** What the join reads of a decision. */
type Choice = Pick<Decision, "source" | "text">;

/**
 * The question a decision answers: the title of the closed decision card it was chosen on, or
 * undefined without such a card (missing, open again, dropped or changed). `decisions` is the
 * whole log.
 *
 * Another card's question would be worse than none, and a sync can give a card another code
 * while its decision keeps the old one in its source. So the text must still be one of the
 * card's options, and of two decisions that both answer the card, neither has its question.
 *
 * Accepted: a title edited after the choice shows as the question. Nothing stores the title the
 * founder answered, so the edit cannot be detected.
 */
export function questionOf(
  decision: Choice,
  desk: readonly QuestionCard[],
  decisions: readonly Choice[],
): string | undefined {
  const code = chosenOn(decision);
  if (code === undefined) return undefined;
  const answers = (d: Choice, card: QuestionCard): boolean =>
    (cardOptions(card) ?? []).some((option) => option.line.trimEnd() === d.text.trimEnd());
  const card = desk.find((c) => c.code === code && c.status === "done" && answers(decision, c));
  if (card === undefined) return undefined;
  const claims = decisions.filter((d) => d.source === decision.source && answers(d, card));
  return claims.length > 1 ? undefined : card.title;
}

/** The most characters of a question in a line. A tool's card title holds at most 120. */
export const QUESTION_MAX = 160;

/** The question on one line, cut to its own room so it takes none of the answer's. */
function shortQuestion(question: string): string {
  const chars = Array.from(question.replace(/\s+/gu, " ").trim());
  if (chars.length <= QUESTION_MAX) return chars.join("");
  return `${chars.slice(0, QUESTION_MAX).join("").trimEnd()}…`;
}

/** A sentence's end, a closing quote or bracket after it allowed. */
const ENDS = /[.?!…]["”')\]]*$/u;

/** The question as a sentence, for the Desk's history. */
export function questionSentence(question: string): string {
  const text = shortQuestion(question);
  return ENDS.test(text) ? text : `${text}.`;
}

/** Double quotation marks of any form: one in a title would end the quote around it. */
const DOUBLE_QUOTES = /["“”„‟«»＂]/gu;

/**
 * An answer with its question first, for one line of a file or the terminal. The question is
 * quoted: a tool wrote the title, so it must not read as the founder's own rule.
 */
export function answered(question: string | undefined, text: string): string {
  if (question === undefined) return text;
  return `"${shortQuestion(question).replace(DOUBLE_QUOTES, "'")}" Answer: ${text}`;
}

/** The words a search matches: the question's count as the answer's do. */
export function searchedText(question: string | undefined, text: string): string {
  return question === undefined ? text : `${question} ${text}`;
}
