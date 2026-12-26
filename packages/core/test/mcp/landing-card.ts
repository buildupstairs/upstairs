import { cardOptions, type Decision, type DeskCard } from "../../src/index.ts";

// The example card of the landing page (the founder's short landing, decisions 796 and 819),
// answered. Core cannot import the page, so the question and the answers stand here again.

/** The question's words a founder would search for. No answer holds both. */
export const LANDING_QUERY = "payments import";

export const LANDING_CARD: DeskCard = {
  code: "P03",
  date: "2026-11-10",
  kind: "decision",
  status: "done",
  source: "Claude Code",
  title: "Ship the payments import this week?",
  text: [
    "The import works, and its tests pass on new files. Old exports with empty rows still fail.",
    "",
    "Options:",
    "1. Ship Thursday: The import goes live. Old exports show a clear error.",
    "2. Fix old files first: Claude Code handles empty rows. It ships next week.",
    "3. Drop old files: The import takes new exports only.",
  ].join("\n"),
};

/** The three answers, each as the option's line. */
export const LANDING_ANSWERS: readonly string[] = (cardOptions(LANDING_CARD) ?? []).map(
  (option) => option.line,
);

/** The decision a choice on the card saves: the option's line, and the card's code as source. */
export function landingDecision(text: string, over: Partial<Decision> = {}): Decision {
  return {
    id: "D1",
    date: "2026-11-10",
    origin: "founder",
    source: "upstairs desk P03",
    text,
    ...over,
  };
}
