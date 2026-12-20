import type { DeskCard } from "../desk.ts";
import type { ParkedIdea } from "../parked.ts";
import { REVIEW_CARD_SOURCE, REVIEW_CARD_TEXT, REVIEW_CARD_TITLE } from "./messages.ts";
import type { Change } from "./store.ts";
import { lineText } from "./text.ts";

// The founder's weekly review of the parked ideas (call 198). From Friday on,
// the frame puts one card on the desk before a write tool runs: it lists every
// open idea whose plan week has reached its Friday and that no review card
// listed yet, a dismissed review card left out (ruling R7). One card a period,
// Friday to Thursday; an idea that comes due after the card waits for the next
// period. A read tool never puts it there.

const DAY_MS = 24 * 60 * 60 * 1000;
const FRIDAY = 5;
/** A plan week starts on a Monday; its Friday is 4 days later. */
const MONDAY_TO_FRIDAY = 4;

/** The date `days` after a `YYYY-MM-DD` date. */
function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The latest Friday on or before `today` (`YYYY-MM-DD`): the first day of its review period. */
export function periodStart(today: string): string {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, -((weekday - FRIDAY + 7) % 7));
}

/** The line of a review card that lists an idea: `- I2: <idea> (<reason>)`. */
const LISTED = /^- (I[1-9][0-9]*):/;
/** The heading of a block report_result appends to a card (call 194). */
const APPENDED = /^### (?:Result|Blocked)/;

/**
 * The ideas the parked_review cards list, of any date, that count as reviewed:
 * a card that is open or done lists them, a dismissed one does not. "Close
 * the review" on the Desk dismisses the card and leaves its ideas parked, so
 * the next period's card lists them again (ruling R7); "Finish the review",
 * once no idea waits, marks it done (decision 408). Only the part the
 * review generated lists ideas: the lines before the first block that
 * report_result appended. An idea named in such a block, as in
 * "- I2: keep for later", is not listed by it (call 198 loses no idea).
 */
function listedIds(desk: readonly DeskCard[]): Set<string> {
  const ids = new Set<string>();
  for (const card of desk) {
    if (card.kind !== "parked_review" || card.status === "dismissed") continue;
    for (const line of card.text.split("\n")) {
      if (APPENDED.test(line)) break;
      const id = LISTED.exec(line)?.[1];
      if (id !== undefined) ids.add(id);
    }
  }
  return ids;
}

/** Oldest first: the day the idea was parked, then its number. */
function oldestFirst(a: ParkedIdea, b: ParkedIdea): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return Number(a.id.slice(1)) - Number(b.id.slice(1));
}

/** One line per idea, whatever line breaks or `**` its text holds, so the card reads back. */
function ideaLine(idea: ParkedIdea): string {
  const text = lineText(idea.text);
  return `- ${idea.id}: ${text === "" ? "" : `${text} `}(${lineText(idea.reason)})`;
}

/**
 * The review card due on `today`, or undefined. An idea is due when it is
 * open and the Friday of its plan week is on or before `today`; it is listed
 * when a parked_review card that is not dismissed has a line that starts with
 * `- <id>:` before its first `### Result` or `### Blocked` line (`listedIds`).
 * There is a
 * card when no parked_review card is dated on or after `periodStart(today)`
 * and at least one due idea is not listed; the card lists each of them,
 * oldest first.
 */
export function parkedReviewCard(
  parked: readonly ParkedIdea[],
  desk: readonly DeskCard[],
  today: string,
): Extract<Change, { kind: "card" }> | undefined {
  const start = periodStart(today);
  if (desk.some((card) => card.kind === "parked_review" && card.date >= start)) return undefined;
  const listed = listedIds(desk);
  const due = parked
    .filter((idea) => idea.status === "open" && !listed.has(idea.id))
    .filter((idea) => addDays(idea.plan_week, MONDAY_TO_FRIDAY) <= today)
    .sort(oldestFirst);
  if (due.length === 0) return undefined;
  return {
    kind: "card",
    room: "company",
    card: {
      date: today,
      kind: "parked_review",
      source: REVIEW_CARD_SOURCE,
      title: REVIEW_CARD_TITLE,
      text: [REVIEW_CARD_TEXT, ...due.map(ideaLine)].join("\n"),
    },
  };
}
