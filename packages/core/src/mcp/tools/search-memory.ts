import { z } from "zod";
import type { Decision } from "../../decisions.ts";
import type { MemoryFile } from "../../memory.ts";
import type { ParkedIdea } from "../../parked.ts";
import { defineTool } from "../frame.ts";
import { fill } from "../messages.ts";
import { matchScore } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import { decisionItem, readFact, text, type Origin } from "./shared.ts";

export type { Origin } from "./shared.ts";

const DEFAULT_LIMIT = 8;

export type MemoryItem = {
  kind: "decision" | "fact" | "parked";
  /** `D2`, `memory/pricing.md` or `I1`. */
  ref: string;
  date?: string;
  /** On every decision and fact, never on a parked idea. */
  origin?: Origin;
  /** Only on a decision whose log entry says the founder confirmed it. */
  confirmed?: "founder";
  text: string;
};

/** An item with what it is ranked by. `seq` is its place in its file. */
type Candidate = { item: MemoryItem; topic: string; seq: number };

function decisionItems(decisions: readonly Decision[]): Candidate[] {
  return decisions.map((d, seq) => {
    const { id, ...rest } = decisionItem(d);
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

/**
 * Best score first, then the newest date (an item without a date last), then
 * the ref and the place in the file, both from the end: on one date the later
 * decision `D10` comes before `D9`, and a later line before an earlier one.
 */
function ranked(a: { candidate: Candidate; score: number }, b: typeof a): number {
  if (a.score !== b.score) return b.score - a.score;
  const x = a.candidate.item.date ?? "";
  const y = b.candidate.item.date ?? "";
  if (x !== y) return x < y ? 1 : -1;
  return (
    refs.compare(b.candidate.item.ref, a.candidate.item.ref) || b.candidate.seq - a.candidate.seq
  );
}

/**
 * Searches the decisions, the facts of the memory files and the open parked
 * ideas, with no model: each query word scores on the kind, the topic (a
 * fact's file) or the text (matchScore). A memory file that did not load is
 * not in the state, so it is not searched.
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
      ...decisionItems(state.decisions),
      ...state.memory.flatMap(factItems),
      ...parkedItems(state.parked),
    ];
    const items = candidates
      .map((candidate) => {
        const { item, topic } = candidate;
        return { candidate, score: matchScore(query, { kind: item.kind, topic, text: item.text }) };
      })
      .filter((entry) => entry.score > 0)
      .sort(ranked)
      .slice(0, limit ?? DEFAULT_LIMIT)
      .map((entry) => entry.candidate.item);

    return {
      items,
      message:
        items.length === 0
          ? MESSAGES.SEARCH_MEMORY_NOTHING
          : fill(MESSAGES.SEARCH_MEMORY_FOUND, { n: String(items.length) }),
    };
  },
});
