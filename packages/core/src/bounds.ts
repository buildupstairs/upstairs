import type { Agent } from "./agent.ts";
import type { Company } from "./company.ts";
import type { Decision } from "./decisions.ts";
import type { DeskCard } from "./desk.ts";
import type { MemoryFile } from "./memory.ts";
import type { ParkedIdea } from "./parked.ts";
import type { Plan } from "./plan.ts";
import type { Issue } from "./result.ts";
import type { Run } from "./runs.ts";

// The database's bounds on the files (calls 231 and 356), so `doctor` names a
// field that would not fit before sync imports it. A one-line field holds 1
// to 1,000 characters and no line break, a short field up to 10,000, a body
// up to 100,000; a company name at most 200 and a slug at most 100. A
// character is a code point, as PostgreSQL's char_length counts it: an emoji
// is one character here and two in JavaScript's `.length`. PostgreSQL text
// cannot hold U+0000, so no field may. A plan item id and a card code hold at
// most 16 characters, and the number of a decision, an idea, a run or a card
// fits a 32-bit integer column: 1 to 2,147,483,647 (Task A2 uses the same).

export const BOUNDS = {
  line: 1000,
  short: 10000,
  body: 100000,
  companyName: 200,
  slug: 100,
  id: 16,
  number: 2147483647,
} as const;

/** The characters of `text` as PostgreSQL's char_length counts them: code points. */
export function charCount(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

export type BoundProblem = "nul" | "line_break" | "empty" | "too_long" | "too_large";

/** A field the database would refuse: the file, the field, what is wrong, its length and its bound. */
export type BoundIssue = Issue & {
  field: string;
  problem: BoundProblem;
  count: number;
  max: number;
};

export function isBoundIssue(issue: Issue): issue is BoundIssue {
  return "field" in issue && "problem" in issue;
}

function format(n: number): string {
  return n.toLocaleString("en-US");
}

const MESSAGE: Record<BoundProblem, (count: number, max: number) => string> = {
  nul: () => "holds the character U+0000, which sync cannot store",
  line_break: () => "has a line break, and sync stores it as one line",
  empty: () => "is empty, and sync needs at least 1 character",
  too_large: (_count, max) => `its number is above ${format(max)}, the most sync can store`,
  too_long: (count, max) =>
    `${format(count)} characters, more than the ${format(max)} sync can store`,
};

type Kind = { max: number; oneLine: boolean; required: boolean };
const LINE: Kind = { max: BOUNDS.line, oneLine: true, required: true };
const NAME: Kind = { max: BOUNDS.companyName, oneLine: true, required: true };
const SHORT: Kind = { max: BOUNDS.short, oneLine: false, required: false };
const SHORT_REQUIRED: Kind = { max: BOUNDS.short, oneLine: false, required: true };
const BODY: Kind = { max: BOUNDS.body, oneLine: false, required: false };
const SLUG: Kind = { max: BOUNDS.slug, oneLine: true, required: true };

/** The first thing the database would refuse in `value`, or `undefined`. */
function problemOf(
  value: string,
  kind: Kind,
): { problem: BoundProblem; count: number } | undefined {
  const count = charCount(value);
  if (value.includes("\u0000")) return { problem: "nul", count };
  if (kind.oneLine && value.includes("\n")) return { problem: "line_break", count };
  if (kind.required && count === 0) return { problem: "empty", count };
  if (count > kind.max) return { problem: "too_long", count };
  return undefined;
}

/** What a folder or a synced state holds; a list that did not load is absent. */
export type BoundsInput = {
  company?: Company;
  plan?: Plan;
  agents?: Agent[];
  memory?: MemoryFile[];
  decisions?: Decision[];
  parked?: ParkedIdea[];
  desk?: DeskCard[];
  runs?: Run[];
};

/** One issue for each field of `state` over the database's bounds, naming the file and the field. */
export function boundIssues(state: BoundsInput): BoundIssue[] {
  const issues: BoundIssue[] = [];
  const check = (path: string, field: string, value: string | undefined, kind: Kind): void => {
    if (value === undefined) return;
    const found = problemOf(value, kind);
    if (found === undefined) return;
    issues.push({
      path,
      message: `${field}: ${MESSAGE[found.problem](found.count, kind.max)}`,
      field,
      problem: found.problem,
      count: found.count,
      max: kind.max,
    });
  };
  /** A plan item id or a card code: at most 16 characters; a log's number: a 32-bit integer. */
  const id = (path: string, value: string, numbered: boolean): void => {
    const count = charCount(value);
    const number = Number(value.slice(1));
    let found: { problem: BoundProblem; count: number; max: number } | undefined;
    if (count > BOUNDS.id) found = { problem: "too_long", count, max: BOUNDS.id };
    else if (numbered && number > BOUNDS.number)
      found = { problem: "too_large", count: number, max: BOUNDS.number };
    if (found === undefined) return;
    issues.push({
      path,
      message: `${value}: ${MESSAGE[found.problem](found.count, found.max)}`,
      field: value,
      ...found,
    });
  };
  const list = (path: string, field: string, values: readonly string[], kind: Kind): void => {
    values.forEach((v, i) => check(path, `${field}.${i}`, v, kind));
  };

  const c = state.company;
  if (c) {
    const path = "upstairs/company.md";
    check(path, "name", c.name, NAME);
    check(path, "offer", c.offer, SHORT);
    check(path, "audience", c.audience, SHORT);
    check(path, "voice", c.voice, SHORT);
    for (const key of Object.keys(c.numbers)) {
      if (key.includes("\u0000")) check(path, "numbers", key, LINE);
    }
    list(path, "tools", c.tools, LINE);
    check(path, "notes", c.notes, BODY);
  }

  const p = state.plan;
  if (p) {
    const path = "upstairs/plan.md";
    check(path, "quarter_goal", p.quarter_goal, SHORT);
    for (const item of p.items) {
      id(path, item.id, false);
      check(path, `${item.id}.text`, item.text, SHORT_REQUIRED);
      check(path, `${item.id}.agent`, item.agent, LINE);
    }
    check(path, "notes", p.notes, BODY);
  }

  for (const a of state.agents ?? []) {
    const path = `upstairs/agents/${a.slug}.md`;
    check(path, "slug", a.slug, SLUG);
    check(path, "role", a.role, LINE);
    check(path, "name", a.name, LINE);
    check(path, "goal", a.goal, SHORT_REQUIRED);
    check(path, "metric.source", a.metric.source, LINE);
    check(path, "metric.key", a.metric.key, LINE);
    check(path, "schedule", a.schedule, LINE);
    list(path, "skills", a.skills, LINE);
    list(path, "connections", a.connections, LINE);
    check(path, "job", a.job, BODY);
  }

  for (const m of state.memory ?? []) {
    const path = `upstairs/memory/${m.slug}.md`;
    check(path, "slug", m.slug, SLUG);
    check(path, "title", m.title, LINE);
    check(path, "facts", m.facts, BODY);
  }

  for (const d of state.decisions ?? []) {
    const path = "upstairs/decisions.md";
    id(path, d.id, true);
    check(path, `${d.id}.source`, d.source, LINE);
    check(path, `${d.id}.text`, d.text, BODY);
  }

  for (const i of state.parked ?? []) {
    const path = "upstairs/parked.md";
    id(path, i.id, true);
    check(path, `${i.id}.agent`, i.agent, LINE);
    check(path, `${i.id}.reason`, i.reason, LINE);
    check(path, `${i.id}.text`, i.text, BODY);
  }

  for (const card of state.desk ?? []) {
    const path = "upstairs/desk.md";
    id(path, card.code, true);
    check(path, `${card.code}.agent`, card.agent, LINE);
    check(path, `${card.code}.plan_item`, card.plan_item, LINE);
    check(path, `${card.code}.source`, card.source, LINE);
    check(path, `${card.code}.title`, card.title, LINE);
    check(path, `${card.code}.text`, card.text, BODY);
  }

  for (const r of state.runs ?? []) {
    const path = "upstairs/runs.md";
    id(path, r.id, true);
    check(path, `${r.id}.agent`, r.agent, LINE);
    check(path, `${r.id}.plan_item`, r.plan_item, LINE);
    check(path, `${r.id}.output`, r.output, LINE);
    check(path, `${r.id}.source`, r.source, LINE);
    check(path, `${r.id}.task`, r.task, LINE);
    check(path, `${r.id}.text`, r.text, BODY);
  }
  return issues;
}
