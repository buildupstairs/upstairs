import {
  answered,
  BOUNDS,
  COMPANY_TOPICS,
  type CompanyTopic,
  floorName,
  questionOf,
  searchedText,
} from "@upstairs/core";
import {
  type AgentBriefSections,
  type CompanyState,
  matchScore,
  readFact,
} from "@upstairs/core/mcp";
import { doneWhenFor, namedSkill, resolveKind, resolveMode } from "./index.ts";
import {
  type Brief,
  BRIEF_SECTIONS,
  type BriefInput,
  buildBrief,
  type DatedLine,
  type Origin,
  type RecentDraft,
} from "@upstairs/core/brief";

// The brief from a company's state (plan 2026-12-14-rc-minimum-loop, Task 11): what
// get_agent_brief returns to a local host, the founder's own tool, through `upstairs mcp`. The
// cloud run's brief is built from the database by the web app; this one
// from the folder's files, by the same rules where the files hold the same data, and through the
// same pure builder (`@upstairs/core/brief`). Where the folder has no such data:
// - company.md's numbers carry no date, so they are dated the day the brief reads them;
// - there is no scorecard in the folder, so the company section has none;
// - desk.md keeps no founder's note, so recent work carries outcomes only;
// - decisions.md has no status: every decision of origin founder, data or ai is a candidate.
// The helpers below are shared with brief-input.ts, so both read lines and rank facts alike.

const MAX_FACTS = 12;
const MAX_MINE = 5;
const TEAM_DAYS = 7;
const MAX_TEAM = 20;

const TOPICS: ReadonlySet<string> = new Set(COMPANY_TOPICS);

export const isOrigin = (value: string): value is Origin =>
  value === "founder" || value === "data" || value === "ai";

/** The dated lines of a memory file's facts: only lines with the Upstairs suffix (CI-4). */
export function datedLines(facts: string, source: string): DatedLine[] {
  return facts.split("\n").flatMap((raw): DatedLine[] => {
    const fact = readFact(raw);
    if (fact === undefined || fact.date === undefined || !isOrigin(fact.origin)) return [];
    return [{ text: fact.text, origin: fact.origin, date: fact.date, source }];
  });
}

/** The date `days` before `today` (YYYY-MM-DD). */
export function daysBefore(today: string, days: number): string {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

/** The outcome of a draft by its card's status. */
export function outcomeOf(status: string): RecentDraft["outcome"] {
  if (status === "done") return "reviewed";
  if (status === "dismissed") return "rejected";
  return "open";
}

/** A line the facts search may pick: a memory fact or a decision. */
export type FactCandidate = {
  line: DatedLine;
  topic: string;
  kind: "fact" | "decision";
  seq: number;
  /** Only on a decision chosen on a card: the question it answers (`questionOf`). */
  question?: string;
};

/**
 * At most 12 lines by search_memory's order: score, then the score of the line's own words
 * without its question, then newest, then latest in its file.
 */
export function searchFacts(query: string, candidates: FactCandidate[]): DatedLine[] {
  return candidates
    .map((c) => {
      const scoreOf = (text: string): number =>
        matchScore(query, { kind: c.kind, topic: c.topic, text });
      return {
        c,
        score: scoreOf(searchedText(c.question, c.line.text)),
        own: scoreOf(c.line.text),
      };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      if (a.own !== b.own) return b.own - a.own;
      if (a.c.line.date !== b.c.line.date) return a.c.line.date < b.c.line.date ? 1 : -1;
      return b.c.seq - a.c.seq;
    })
    .slice(0, MAX_FACTS)
    .map((entry) => entry.c.line);
}

/**
 * The brief input with the question before each fact that answers one, by the fact's source. The
 * builder is frozen (the signed Q eval hashes it), so the two are joined before it. Its bounds
 * stay the answers': a question goes in, the best match first, only while no line gets longer
 * than the builder takes and no fact leaves the section for it.
 */
export function withQuestions(
  input: BriefInput,
  questions: ReadonlyMap<string, string>,
): BriefInput {
  let out = input;
  input.facts.forEach((fact, at) => {
    const question = fact.source === undefined ? undefined : questions.get(fact.source);
    if (question === undefined) return;
    const text = answered(question, fact.text);
    if (text.length > BOUNDS.line) return;
    const next = { ...out, facts: out.facts.with(at, { ...fact, text }) };
    if (!buildBrief(next).cut.includes("Relevant facts")) out = next;
  });
  return out;
}

/** The brief input of the agent `agentSlug` from a company's state, or null without one. */
export function briefInputFromState(
  state: CompanyState,
  agentSlug: string,
  today: string,
): BriefInput | null {
  const { company, plan } = state;
  const agent = state.agents.find((a) => a.slug === agentSlug);
  if (company === undefined || agent === undefined) return null;

  const skill = namedSkill(agent.skills);
  const item = plan?.items.find((i) => i.agent === agent.slug && !i.done) ?? null;
  const mode = resolveMode({
    ...(item?.mode === undefined ? {} : { itemMode: item.mode }),
    ...(skill === null ? {} : { skill }),
    role: agent.role,
  });
  const taskText = item?.text ?? agent.goal;

  const topics = Object.fromEntries(COMPANY_TOPICS.map((t) => [t, [] as DatedLine[]])) as Record<
    CompanyTopic,
    DatedLine[]
  >;
  const candidates: FactCandidate[] = [];
  for (const file of state.memory) {
    const lines = datedLines(file.facts, `memory/${file.slug}.md`);
    if (TOPICS.has(file.slug)) {
      topics[file.slug as CompanyTopic] = lines;
      continue;
    }
    lines.forEach((line, seq) => candidates.push({ line, topic: file.slug, kind: "fact", seq }));
  }
  const questions = new Map<string, string>();
  for (const d of state.decisions ?? []) {
    if (!isOrigin(d.origin)) continue;
    const number = Number(d.id.slice(1));
    const question = questionOf(d, state.desk ?? [], state.decisions ?? []);
    if (question !== undefined) questions.set(d.id, question);
    candidates.push({
      line: { text: d.text, origin: d.origin, date: d.date, source: d.id },
      topic: "",
      kind: "decision",
      seq: number,
      ...(question === undefined ? {} : { question }),
    });
  }

  const numbers: DatedLine[] = Object.entries(company.numbers).map(([label, value]) => ({
    text: `${label}: ${String(value)}`,
    origin: "founder",
    date: today,
    source: "company.md",
  }));

  // desk.md lists cards oldest first; the newest come first here, as the Desk's order.
  const reviews = (state.desk ?? []).filter((c) => c.kind === "review").reverse();
  const draft = (c: (typeof reviews)[number]): RecentDraft => ({
    code: c.code,
    title: c.title,
    date: c.date,
    outcome: outcomeOf(c.status),
    note: null,
  });
  const since = daysBefore(today, TEAM_DAYS);
  const mine = reviews.filter((c) => c.agent === agent.slug).slice(0, MAX_MINE);
  const team = reviews.filter((c) => c.agent !== agent.slug && c.date >= since).slice(0, MAX_TEAM);

  const input: BriefInput = {
    company: {
      name: company.name,
      offer: company.offer,
      audience: company.audience,
      stage: floorName(company.stage),
      numbers,
      scorecard: null,
    },
    task: {
      itemId: item?.id ?? null,
      text: taskText,
      // Decision 744: the item's own lines at format 2, else the named skill's (rc Task 13).
      doneWhen: doneWhenFor(item?.done_when, skill),
      mode: mode.mode,
      modeFrom: mode.from,
    },
    agent: {
      slug: agent.slug,
      kind: resolveKind({ ...(skill === null ? {} : { skill }), role: agent.role }),
      skill,
    },
    topics,
    facts: searchFacts(taskText, candidates),
    recent: { mine: mine.map(draft), team: team.map(draft) },
    founderNote: null,
    disagreements: [],
  };
  return withQuestions(input, questions);
}

const SECTION_HEADS: ReadonlyMap<string, string> = new Map(
  BRIEF_SECTIONS.map((name) => [`## ${name}`, name]),
);

/**
 * The brief's sections in the builder's order, each with its heading's name and its lines,
 * with the brief's hash and the sections it cut: get_agent_brief's `brief` (rc Task 11).
 */
export function briefSections(brief: Brief): AgentBriefSections {
  const sections: AgentBriefSections["sections"] = [];
  for (const line of brief.text.split("\n")) {
    const name = SECTION_HEADS.get(line);
    if (name !== undefined) {
      sections.push({ title: name, text: "" });
      continue;
    }
    const current = sections.at(-1);
    if (current === undefined) continue; // the title line above the first section
    current.text = current.text === "" ? line : `${current.text}\n${line}`;
  }
  // The blank line between two sections belongs to neither.
  for (const section of sections) section.text = section.text.replace(/\n+$/, "");
  return { hash: brief.hash, cut: brief.cut, sections };
}

/** get_agent_brief's brief for a local host: built from the company's state. */
export function stateBrief(input: {
  state: CompanyState;
  agent: string;
  today: string;
}): AgentBriefSections | null {
  const briefInput = briefInputFromState(input.state, input.agent, input.today);
  return briefInput === null ? null : briefSections(buildBrief(briefInput));
}
