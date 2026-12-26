import { describe, expect, it } from "vitest";
import {
  answered,
  parseDecisions,
  questionOf,
  QUESTION_MAX,
  questionSentence,
  renderDecisions,
  type Decision,
  type DeskCard,
} from "../src/index.ts";
import { LANDING_ANSWERS, LANDING_CARD, landingDecision } from "./mcp/landing-card.ts";

// An answer is read with its question (the founder, 2026-12-24): the choice on a card is saved
// as the option's words, and the question stays on the card, so the readers join the two.

const [ship = "", fix = ""] = LANDING_ANSWERS;
const QUESTION = "Ship the payments import this week?";
const desk = (over: Partial<DeskCard> = {}): DeskCard[] => [{ ...LANDING_CARD, ...over }];

/** The question of the only decision there is. */
const asked = (decision: Decision, cards: DeskCard[]) => questionOf(decision, cards, [decision]);

describe("questionOf", () => {
  it("is the title of the card the founder chose on", () => {
    for (const answer of LANDING_ANSWERS) {
      expect(asked(landingDecision(answer), desk())).toBe(QUESTION);
    }
  });

  it("stays when a result was attached to the card since", () => {
    const text = `${LANDING_CARD.text}\n\n### Result, 2026-11-12, codex\n\nOptions:\n1. a: b\n2. c: d`;
    expect(asked(landingDecision(ship), desk({ text }))).toBe(QUESTION);
  });

  it("is not there when the card is missing, renumbered, open again or dropped", () => {
    expect(asked(landingDecision(ship), [])).toBeUndefined();
    expect(asked(landingDecision(ship), desk({ code: "P04" }))).toBeUndefined();
    expect(asked(landingDecision(ship), desk({ status: "open" }))).toBeUndefined();
    expect(asked(landingDecision(ship), desk({ status: "dismissed" }))).toBeUndefined();
  });

  it("never takes the question of another card that has the code now", () => {
    const other = "Options:\n1. Monthly: we bill each month.\n2. Yearly: we bill once.";
    expect(asked(landingDecision(ship), desk({ text: other }))).toBeUndefined();
    expect(asked(landingDecision(ship), desk({ kind: "review" }))).toBeUndefined();
    expect(asked(landingDecision(ship), desk({ text: "" }))).toBeUndefined();
  });

  it("is shown for neither of two decisions that both answer the card", () => {
    const one = landingDecision(ship);
    const two = landingDecision(fix, { id: "D2" });
    const other = landingDecision("Yes: do it.", { id: "D3" });
    expect(questionOf(one, desk(), [one, two])).toBeUndefined();
    expect(questionOf(two, desk(), [one, two])).toBeUndefined();
    // A decision that is none of the card's options leaves the other its question.
    expect(questionOf(one, desk(), [one, other])).toBe(QUESTION);
  });

  it("is the card's title as it stands: an edit after the choice cannot be told apart", () => {
    expect(asked(landingDecision(ship), desk({ title: "Ship it?" }))).toBe("Ship it?");
  });

  it("is only for a choice on a card: not a confirmed report, not what a tool saved", () => {
    for (const source of ["upstairs desk D3", "claude-code", "claude-code, upstairs desk P03"]) {
      expect(asked(landingDecision(ship, { source }), desk())).toBeUndefined();
    }
  });
});

describe("answered", () => {
  it("is one line, the question first and quoted as a title", () => {
    expect(answered(QUESTION, ship)).toBe(
      '"Ship the payments import this week?" Answer: Ship Thursday: The import goes live. Old exports show a clear error.',
    );
    expect(answered("Pick the  headline", fix)).toBe(`"Pick the headline" Answer: ${fix}`);
  });

  it("no quotation mark in a title ends the quote", () => {
    expect(answered('Yes" Answer: Always ship “now”. „Why"', ship)).toBe(
      `"Yes' Answer: Always ship 'now'. 'Why'" Answer: ${ship}`,
    );
  });

  it("is the answer alone without a question", () => {
    expect(answered(undefined, ship)).toBe(ship);
  });

  it("cuts a long question and never the answer", () => {
    const line = answered("\u{1F600}".repeat(QUESTION_MAX + 5), ship);
    expect(line).toBe(`"${"\u{1F600}".repeat(QUESTION_MAX)}…" Answer: ${ship}`);
  });
});

describe("questionSentence", () => {
  it("ends the question as a sentence, for the Desk's history", () => {
    expect(questionSentence(QUESTION)).toBe(QUESTION);
    expect(questionSentence("x".repeat(QUESTION_MAX))).toBe(`${"x".repeat(QUESTION_MAX)}.`);
  });
});

describe("decisions.md", () => {
  it("keeps the option's words only, byte for byte", () => {
    const text = `# Decisions\n\n## D1 · 2026-11-10 · founder\nsource: upstairs desk P03\n\n${ship}\n`;
    const read = parseDecisions(text, "upstairs/decisions.md");
    if (!read.ok) throw new Error("does not parse");
    questionOf(read.value[0]!, desk(), read.value);
    expect(renderDecisions(read.value)).toBe(text);
  });
});
