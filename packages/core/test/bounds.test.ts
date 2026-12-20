import { mkdtemp, rm, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOUNDS, boundIssues, charCount, isBoundIssue } from "../src/bounds.ts";
import { validateFolder } from "../src/folder.ts";
import type { SyncedState } from "../src/sync/records.ts";
import { baseState, clone } from "./sync/fixture.ts";

// An emoji is one character to PostgreSQL's char_length and two to `.length` (call 231).
const EMOJI = "😀";

type Kind = "line" | "name" | "short" | "body";
type Field = {
  path: string;
  field: string;
  kind: Kind;
  /** Whether the database needs at least one character. */
  required: boolean;
  set: (s: SyncedState, value: string) => void;
};

const company = "upstairs/company.md";
const plan = "upstairs/plan.md";
const agent = "upstairs/agents/juno.md";
const memory = "upstairs/memory/customers.md";

const FIELDS: Field[] = [
  {
    path: company,
    field: "name",
    kind: "name",
    required: true,
    set: (s, v) => void (s.company!.name = v),
  },
  {
    path: company,
    field: "offer",
    kind: "short",
    required: false,
    set: (s, v) => void (s.company!.offer = v),
  },
  {
    path: company,
    field: "audience",
    kind: "short",
    required: false,
    set: (s, v) => void (s.company!.audience = v),
  },
  {
    path: company,
    field: "voice",
    kind: "short",
    required: false,
    set: (s, v) => void (s.company!.voice = v),
  },
  {
    path: company,
    field: "notes",
    kind: "body",
    required: false,
    set: (s, v) => void (s.company!.notes = v),
  },
  {
    path: company,
    field: "tools.0",
    kind: "line",
    required: true,
    set: (s, v) => void (s.company!.tools[0] = v),
  },
  {
    path: plan,
    field: "quarter_goal",
    kind: "short",
    required: false,
    set: (s, v) => void (s.plan!.quarter_goal = v),
  },
  {
    path: plan,
    field: "notes",
    kind: "body",
    required: false,
    set: (s, v) => void (s.plan!.notes = v),
  },
  {
    path: plan,
    field: "P1.text",
    kind: "short",
    required: true,
    set: (s, v) => void (s.plan!.items[0]!.text = v),
  },
  {
    path: plan,
    field: "P1.agent",
    kind: "line",
    required: true,
    set: (s, v) => void (s.plan!.items[0]!.agent = v),
  },
  {
    path: agent,
    field: "role",
    kind: "line",
    required: true,
    set: (s, v) => void (s.agents[0]!.role = v),
  },
  {
    path: agent,
    field: "name",
    kind: "line",
    required: true,
    set: (s, v) => void (s.agents[0]!.name = v),
  },
  {
    path: agent,
    field: "goal",
    kind: "short",
    required: true,
    set: (s, v) => void (s.agents[0]!.goal = v),
  },
  {
    path: agent,
    field: "metric.source",
    kind: "line",
    required: true,
    set: (s, v) => void (s.agents[0]!.metric.source = v),
  },
  {
    path: agent,
    field: "metric.key",
    kind: "line",
    required: true,
    set: (s, v) => void (s.agents[0]!.metric.key = v),
  },
  {
    path: agent,
    field: "schedule",
    kind: "line",
    required: true,
    set: (s, v) => void (s.agents[0]!.schedule = v),
  },
  {
    path: agent,
    field: "skills.1",
    kind: "line",
    required: true,
    set: (s, v) => void (s.agents[0]!.skills[1] = v),
  },
  {
    path: agent,
    field: "connections.0",
    kind: "line",
    required: true,
    set: (s, v) => void (s.agents[0]!.connections[0] = v),
  },
  {
    path: agent,
    field: "job",
    kind: "body",
    required: false,
    set: (s, v) => void (s.agents[0]!.job = v),
  },
  {
    path: memory,
    field: "title",
    kind: "line",
    required: true,
    set: (s, v) => void (s.memory[0]!.title = v),
  },
  {
    path: memory,
    field: "facts",
    kind: "body",
    required: false,
    set: (s, v) => void (s.memory[0]!.facts = v),
  },
  {
    path: "upstairs/decisions.md",
    field: "D1.source",
    kind: "line",
    required: true,
    set: (s, v) => void (s.decisions[0]!.source = v),
  },
  {
    path: "upstairs/decisions.md",
    field: "D1.text",
    kind: "body",
    required: false,
    set: (s, v) => void (s.decisions[0]!.text = v),
  },
  {
    path: "upstairs/parked.md",
    field: "I1.agent",
    kind: "line",
    required: true,
    set: (s, v) => void (s.parked[0]!.agent = v),
  },
  {
    path: "upstairs/parked.md",
    field: "I1.reason",
    kind: "line",
    required: true,
    set: (s, v) => void (s.parked[0]!.reason = v),
  },
  {
    path: "upstairs/parked.md",
    field: "I1.text",
    kind: "body",
    required: false,
    set: (s, v) => void (s.parked[0]!.text = v),
  },
  {
    path: "upstairs/desk.md",
    field: "G07.agent",
    kind: "line",
    required: true,
    set: (s, v) => void (s.desk[0]!.agent = v),
  },
  {
    path: "upstairs/desk.md",
    field: "G07.plan_item",
    kind: "line",
    required: true,
    set: (s, v) => void (s.desk[0]!.plan_item = v),
  },
  {
    path: "upstairs/desk.md",
    field: "G07.source",
    kind: "line",
    required: true,
    set: (s, v) => void (s.desk[0]!.source = v),
  },
  {
    path: "upstairs/desk.md",
    field: "G07.title",
    kind: "line",
    required: true,
    set: (s, v) => void (s.desk[0]!.title = v),
  },
  {
    path: "upstairs/desk.md",
    field: "G07.text",
    kind: "body",
    required: false,
    set: (s, v) => void (s.desk[0]!.text = v),
  },
  {
    path: "upstairs/runs.md",
    field: "A1.agent",
    kind: "line",
    required: true,
    set: (s, v) => void (s.runs[0]!.agent = v),
  },
  {
    path: "upstairs/runs.md",
    field: "A1.plan_item",
    kind: "line",
    required: true,
    set: (s, v) => void (s.runs[0]!.plan_item = v),
  },
  {
    path: "upstairs/runs.md",
    field: "A1.output",
    kind: "line",
    required: true,
    set: (s, v) => void (s.runs[0]!.output = v),
  },
  {
    path: "upstairs/runs.md",
    field: "A1.source",
    kind: "line",
    required: true,
    set: (s, v) => void (s.runs[0]!.source = v),
  },
  {
    path: "upstairs/runs.md",
    field: "A1.task",
    kind: "line",
    required: true,
    set: (s, v) => void (s.runs[0]!.task = v),
  },
  {
    path: "upstairs/runs.md",
    field: "A1.text",
    kind: "body",
    required: false,
    set: (s, v) => void (s.runs[0]!.text = v),
  },
];

const MAX: Record<Kind, number> = {
  line: BOUNDS.line,
  name: BOUNDS.companyName,
  short: BOUNDS.short,
  body: BOUNDS.body,
};

function withValue(field: Field, value: string): SyncedState {
  const state = clone(baseState());
  field.set(state, value);
  return state;
}

describe("charCount", () => {
  it("counts code points, as PostgreSQL's char_length does", () => {
    expect(charCount(EMOJI)).toBe(1);
    expect(EMOJI.length).toBe(2);
    expect(charCount("Zürich")).toBe(6);
    expect(charCount("")).toBe(0);
  });
});

describe("the database's bounds (call 231)", () => {
  it("takes the base state as it is", () => {
    expect(boundIssues(baseState())).toEqual([]);
  });

  it("has the bounds of the schema", () => {
    expect(BOUNDS).toEqual({
      line: 1000,
      short: 10000,
      body: 100000,
      companyName: 200,
      slug: 100,
      id: 16,
      number: 2147483647,
    });
  });

  for (const field of FIELDS) {
    const max = MAX[field.kind];
    const oneLine = field.kind === "line" || field.kind === "name";

    it(`${field.path} ${field.field}: at most ${max} characters, counted in code points`, () => {
      expect(boundIssues(withValue(field, EMOJI.repeat(max)))).toEqual([]);
      const over = boundIssues(withValue(field, `${EMOJI.repeat(max)}a`));
      expect(over).toEqual([
        {
          path: field.path,
          message: `${field.field}: ${(max + 1).toLocaleString("en-US")} characters, more than the ${max.toLocaleString("en-US")} sync can store`,
          field: field.field,
          problem: "too_long",
          count: max + 1,
          max,
        },
      ]);
      expect(isBoundIssue(over[0]!)).toBe(true);
    });

    it(`${field.path} ${field.field}: no U+0000${oneLine ? ", one line" : ""}${field.required ? ", not empty" : ""}`, () => {
      expect(boundIssues(withValue(field, "a\u0000b")).map((i) => i.problem)).toEqual(["nul"]);
      const lines = boundIssues(withValue(field, "a\nb")).map((i) => i.problem);
      expect(lines).toEqual(oneLine ? ["line_break"] : []);
      const empty = boundIssues(withValue(field, "")).map((i) => i.problem);
      expect(empty).toEqual(field.required ? ["empty"] : []);
    });
  }

  it("caps a slug at 100 characters", () => {
    const state = clone(baseState());
    const slug = "a".repeat(101);
    state.agents[0]!.slug = slug;
    state.memory[0]!.slug = "b".repeat(100);
    expect(boundIssues(state)).toEqual([
      {
        path: `upstairs/agents/${slug}.md`,
        message: "slug: 101 characters, more than the 100 sync can store",
        field: "slug",
        problem: "too_long",
        count: 101,
        max: 100,
      },
    ]);
  });

  it("caps a plan item id and a card code at 16 characters", () => {
    const state = clone(baseState());
    const id = `P${"1".repeat(16)}`;
    const code = `G${"0".repeat(16)}7`;
    state.plan!.items[0]!.id = id;
    state.desk[0]!.code = code;
    expect(boundIssues(state).map((i) => [i.path, i.field, i.problem, i.count, i.max])).toEqual([
      ["upstairs/plan.md", id, "too_long", 17, 16],
      ["upstairs/desk.md", code, "too_long", 18, 16],
    ]);
  });

  it("keeps the numbers of decisions, ideas, runs and cards within a 32-bit integer", () => {
    expect(BOUNDS.id).toBe(16);
    expect(BOUNDS.number).toBe(2147483647);
    const fits = clone(baseState());
    fits.decisions[0]!.id = "D2147483647";
    expect(boundIssues(fits)).toEqual([]);
    const state = clone(baseState());
    state.decisions[0]!.id = "D2147483648";
    state.parked[0]!.id = "I2147483648";
    state.runs[0]!.id = "A9999999999";
    state.desk[0]!.code = "G2147483648";
    expect(boundIssues(state)).toEqual([
      {
        path: "upstairs/decisions.md",
        message: "D2147483648: its number is above 2,147,483,647, the most sync can store",
        field: "D2147483648",
        problem: "too_large",
        count: 2147483648,
        max: 2147483647,
      },
      expect.objectContaining({
        path: "upstairs/parked.md",
        field: "I2147483648",
        problem: "too_large",
      }),
      expect.objectContaining({
        path: "upstairs/desk.md",
        field: "G2147483648",
        problem: "too_large",
      }),
      expect.objectContaining({
        path: "upstairs/runs.md",
        field: "A9999999999",
        problem: "too_large",
      }),
    ]);
  });

  it("refuses U+0000 in a key of numbers", () => {
    const state = clone(baseState());
    state.company!.numbers = { "mrr\u0000": 1 };
    expect(boundIssues(state).map((i) => [i.field, i.problem])).toEqual([["numbers", "nul"]]);
  });

  it("reads what a folder loaded, with lists missing", () => {
    expect(boundIssues({ agents: [] })).toEqual([]);
  });
});

describe("validateFolder", () => {
  it("reports a field over its bound with the file and the field", async () => {
    const root = await mkdtemp(join(tmpdir(), "upstairs-bounds-"));
    try {
      await cp(join(import.meta.dirname, "fixtures/lumen/upstairs"), join(root, "upstairs"), {
        recursive: true,
      });
      expect(await validateFolder(root)).toEqual([]);
      const title = EMOJI.repeat(1001);
      await writeFile(
        join(root, "upstairs/memory/customers.md"),
        `---\ntitle: ${title}\nupdated: 2026-11-08\n---\nFacts.\n`,
      );
      const issues = await validateFolder(root);
      expect(issues.map((i) => [i.path, i.message])).toEqual([
        [
          "upstairs/memory/customers.md",
          "title: 1,001 characters, more than the 1,000 sync can store",
        ],
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
