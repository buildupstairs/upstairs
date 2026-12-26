import { z } from "zod";
import { isBookkeeping, type Decision } from "../../decisions.ts";
import type { MemoryFile } from "../../memory.ts";
import type { ParkedIdea } from "../../parked.ts";
import { searchedText, type QuestionCard } from "../../question.ts";
import type { DecisionStatus } from "../../reported.ts";
import { defineTool } from "../frame.ts";
import { fill } from "../messages.ts";
import { matchScore } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import { decisionItem, inForceOrder, readFact, text, type Origin } from "./shared.ts";

export type { Origin } from "./shared.ts";

const DEFAULT_LIMIT = 8;
/** The best confirmed matches that always keep a place: a report never hides what beats it. */
const CONFIRMED_PLACES = 3;

export type MemoryItem = {
  kind: "decision" | "fact" | "parked";
  /** `D2`, `memory/pricing.md` or `I1`. */
  ref: string;
  date?: string;
  /** On every decision and fact, never on a parked idea. */
  origin?: Origin;
  /** Only on a decision: a confirmed one applies before a reported one. */
  status?: DecisionStatus;
  /** Only on a decision whose log entry says the founder confirmed it. */
  confirmed?: "founder";
  /** Only on a decision chosen on a card: the card's question, which the text answers. */
  question?: string;
  text: string;
};

/** An item with what it is ranked by. `seq` is its place in its file. */
type Candidate = { item: MemoryItem; topic: string; seq: number };

function decisionItems(decisions: readonly Decision[], desk: readonly QuestionCard[]): Candidate[] {
  return decisions.map((d, seq) => {
    const { id, ...rest } = decisionItem(d, desk, decisions);
    return { item: { kind: "decision", ref: id, ...rest }, topic: "", seq };
  });
}

/** One fact per line (`readFact`). Blank lines and headings are left out. */
function factItems(file: MemoryFile): Candidate[] {
  const ref = `memory/${file.slug}.md`;
  return file.facts.split("\n").flatMap((raw, seq): Candidate[] => {
    const fact = readFact(raw);
    if (fact === undefined) return [];
    const item: MemoryItem = {
      kind: "fact",
      ref,
      ...(fact.date === undefined ? {} : { date: fact.date }),
      origin: fact.origin,
      text: fact.text,
    };
    return [{ item, topic: file.slug, seq }];
  });
}

/** Only open ideas are parked; a done or dropped idea is not. */
function parkedItems(parked: readonly ParkedIdea[]): Candidate[] {
  return parked.flatMap((idea, seq): Candidate[] => {
    if (idea.status !== "open") return [];
    const item: MemoryItem = { kind: "parked", ref: idea.id, date: idea.date, text: idea.text };
    return [{ item, topic: "", seq }];
  });
}

const refs = new Intl.Collator("en", { numeric: true });

/** `own` is the score without the question's words: at one score, an item's own words win. */
type Scored = { candidate: Candidate; score: number; own: number };

/**
 * Best score first, then the best own score, then the newest date (an item without a date last), then
 * the ref and the place in the file, both from the end: on one date the later
 * decision `D10` comes before `D9`, and a later line before an earlier one.
 */
function ranked(a: Scored, b: Scored): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.own !== b.own) return b.own - a.own;
  const x = a.candidate.item.date ?? "";
  const y = b.candidate.item.date ?? "";
  if (x !== y) return x < y ? 1 : -1;
  return (
    refs.compare(b.candidate.item.ref, a.candidate.item.ref) || b.candidate.seq - a.candidate.seq
  );
}

/** The list with its decisions sorted, in the places the decisions hold; the rest stays. */
function sortDecisions(list: readonly Scored[], order: (a: Scored, b: Scored) => number): Scored[] {
  const isDecision = (s: Scored): boolean => s.candidate.item.kind === "decision";
  const sorted = list.filter(isDecision).sort(order);
  return list.map((s) => (isDecision(s) ? (sorted.shift() ?? s) : s));
}

/** The first `limit` of the list; the entries of `kept` it would cut take the last places. */
function cutTo(list: readonly Scored[], limit: number, kept: readonly Scored[]): Scored[] {
  const places = new Set(kept.slice(0, limit));
  for (const entry of list) {
    if (places.size >= limit) break;
    places.add(entry);
  }
  return list.filter((entry) => places.has(entry));
}

/**
 * Searches the decisions, the facts of the memory files and the open parked
 * ideas, with no model: each query word scores on the kind, the topic (a
 * fact's file) or the text (matchScore), and the words of the question a
 * decision answers count as its text. A memory file that did not load is
 * not in the state, so it is not searched; a desk.md that did not load only
 * costs the questions. The score decides what the answer
 * holds, at one score an item that matches in its own words before one that
 * matches in its question, then a confirmed decision before a reported one, and the
 * best CONFIRMED_PLACES confirmed matches whatever the reports score; among
 * the decisions it holds, the order is the one they apply in (`inForceOrder`), so
 * a reported one that matches better never stands before a confirmed one.
 */
export const searchMemory = defineTool({
  name: "search_memory",
  readOnly: true,
  input: z.object({
    query: text(2, 120),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  needs: ["decisions", "parked"],
  async run({ query, limit }, _ctx, state) {
    const candidates = [
      ...decisionItems(state.decisions, state.desk ?? []),
      ...state.memory.flatMap(factItems),
      ...parkedItems(state.parked),
    ];
    const place = new Map(inForceOrder(state.decisions).map((d, i) => [d.id, i]));
    const inForce = (a: Scored, b: Scored): number =>
      (place.get(a.candidate.item.ref) ?? 0) - (place.get(b.candidate.item.ref) ?? 0);
    const matches = candidates
      .map((candidate) => {
        const { item, topic } = candidate;
        const scoreOf = (text: string): number =>
          matchScore(query, { kind: item.kind, topic, text });
        const own = scoreOf(item.text);
        if (item.question === undefined) return { candidate, score: own, own };
        return { candidate, score: scoreOf(searchedText(item.question, item.text)), own };
      })
      .filter((entry) => entry.score > 0)
      .sort(ranked);
    const best = sortDecisions(
      matches,
      (a, b) => b.score - a.score || b.own - a.own || inForce(a, b),
    );
    const bookkeeping = new Set(state.decisions.filter(isBookkeeping).map((d) => d.id));
    const kept = best
      .filter(
        ({ candidate: { item } }) => item.status === "confirmed" && !bookkeeping.has(item.ref),
      )
      .slice(0, CONFIRMED_PLACES);
    const items = sortDecisions(cutTo(best, limit ?? DEFAULT_LIMIT, kept), inForce).map(
      (entry) => entry.candidate.item,
    );

    return {
      items,
      message:
        items.length === 0
          ? MESSAGES.SEARCH_MEMORY_NOTHING
          : fill(MESSAGES.SEARCH_MEMORY_FOUND, { n: String(items.length) }),
    };
  },
});
