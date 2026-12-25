import { describe, expect, it } from "vitest";
import {
  diffStates,
  type Decision,
  type RecordChange,
  type Run,
  type SyncedState,
  type SyncRecord,
} from "@upstairs/core";
import { pendingTaken, type Pending } from "../src/sync/pending.ts";

// pendingTaken on its own (final review, narrow fix B): another device's run under the number a
// lost round added, of the same task, day, agent and source but with other words, is no proof
// that the server took the round.

const COMPANY = "ad516070-8e92-43a4-aebf-3a4b5c6d7e8f";
const empty = (): SyncedState => ({
  agents: [],
  memory: [],
  decisions: [],
  parked: [],
  desk: [],
  runs: [],
});
const run = (text: string): Run => ({
  id: "A2",
  date: "2026-11-10",
  status: "done",
  agent: "juno",
  source: "claude-code",
  task: "Draft the second article",
  text,
});

function pendingWith(sent: Run): Pending {
  const state = { ...empty(), runs: [sent] };
  return {
    version: 1,
    id: "0123456789abcdef",
    origin: "https://buildupstairs.com",
    company_id: COMPANY,
    rests_on: 4,
    op: "sync",
    sent: [{ key: "runs.md A2", after: { kind: "run", key: "runs.md A2", value: sent } }],
    read: state,
    state,
    held: { decisions: [], nextSeq: {} },
    entries: [],
    done: { kind: "synced", sent: 1 },
  };
}

const pullWith = (now: Run) => ({
  company_id: COMPANY,
  revision: 5,
  state: { ...empty(), runs: [now] },
  revisions: {},
  held: { decisions: [], nextSeq: {} },
});

describe("pendingTaken and a run", () => {
  it("another device's run with other words under the same number is no proof", () => {
    expect(pendingTaken(pendingWith(run("Mine.")), pullWith(run("Theirs.")))).toBe(false);
  });

  it("the round's own run, grown by a result block since, is", () => {
    expect(pendingTaken(pendingWith(run("Mine.")), pullWith(run("Mine.\n\nPublished.")))).toBe(
      true,
    );
  });
});

// Since row 6 the founder can settle a reported decision on the Desk before the sync that lost
// its answer runs again: its number is then held, and the state no longer shows it. That alone
// proves nothing, since another device's decision can have taken the number and gone: what is
// not certain is sent again, and nothing leaves the files that the server never had.
describe("pendingTaken and a decision the founder settled since", () => {
  const report: Decision = {
    id: "D7",
    date: "2027-01-05",
    origin: "founder",
    source: "claude-code",
    text: "We write to agencies first.",
  };
  const mine = run("Mine.");
  const pending = (decision: Decision, runs: Run[] = [], held: number[] = []): Pending => ({
    ...pendingWith(mine),
    sent: [
      {
        key: "decisions.md D7",
        after: { kind: "decision", key: "decisions.md D7", value: decision },
      },
      ...runs.map((r) => ({
        key: `runs.md ${r.id}`,
        after: { kind: "run" as const, key: `runs.md ${r.id}`, value: r },
      })),
    ],
    held: { decisions: held, nextSeq: {} },
  });
  const pull = (decisions: Decision[], held: number[], runs: Run[] = []) => ({
    ...pullWith(mine),
    state: { ...empty(), decisions, runs },
    held: { decisions: held, nextSeq: {} },
  });

  it("took the round when the rest of it is on the server", () => {
    expect(pendingTaken(pending(report, [mine]), pull([], [7], [mine]))).toBe(true);
  });

  it("took the round when the report's own yes stands there, under its new number", () => {
    const yes: Decision = { ...report, id: "D8", source: "upstairs desk D7" };
    expect(pendingTaken(pending(report), pull([yes], [7]))).toBe(true);
    const other = { ...yes, text: "We write to freelancers first." };
    expect(pendingTaken(pending(report), pull([other], [7]))).toBe(false);
  });

  it("took the round when the founder confirmed it where it stands", () => {
    const now: Decision = { ...report, confirmed: "founder" };
    expect(pendingTaken(pending(report), pull([now], []))).toBe(true);
  });

  it("did not when the number is all there is, or another added record is missing", () => {
    expect(pendingTaken(pending(report), pull([], [7]))).toBe(false);
    expect(pendingTaken(pending(report, [mine]), pull([], [7]))).toBe(false);
    const second = { ...mine, id: "A3", task: "Another" };
    expect(pendingTaken(pending(report, [mine, second]), pull([], [7], [mine]))).toBe(false);
  });

  it("never counts the founder's own decision as settled: only a report is", () => {
    const own: Decision = { ...report, confirmed: "founder" };
    expect(pendingTaken(pending(own, [mine]), pull([], [7], [mine]))).toBe(false);
    const choice: Decision = { ...report, source: "upstairs desk G01" };
    expect(pendingTaken(pending(choice, [mine]), pull([], [7], [mine]))).toBe(false);
  });

  it("did not when the number was held before, or holds another decision", () => {
    expect(pendingTaken(pending(report, [mine], [7]), pull([], [7], [mine]))).toBe(false);
    const other = { ...report, text: "Freelancers." };
    expect(pendingTaken(pending(report, [mine]), pull([other], [], [mine]))).toBe(false);
  });
});

// Two computers can hold one record under one number through git, so a record that is there says
// nothing about the round's others: each must be there itself, or the round is sent again.
describe("pendingTaken wants every record of the round on the server", () => {
  const WEEK = "2027-01-04";
  const D6: Decision = {
    id: "D6",
    date: "2027-01-05",
    origin: "founder",
    source: "claude-code",
    text: "Shared through git.",
  };
  const plan = (week = WEEK): NonNullable<SyncedState["plan"]> => ({
    week_start: week,
    small_minutes: 30,
    items: [],
    notes: "",
  });
  /** One new record of every kind a round can add, beside the shared decision. */
  const ADDED: Record<string, (s: SyncedState) => void> = {
    decision: (s) => s.decisions.push({ ...D6, id: "D7", text: "Only here." }),
    run: (s) => s.runs.push(run("Mine.")),
    idea: (s) =>
      s.parked.push({
        id: "I1",
        date: "2027-01-05",
        status: "open",
        plan_week: WEEK,
        reason: "later",
        text: "A podcast.",
      }),
    card: (s) =>
      s.desk.push({
        code: "G07",
        date: "2027-01-05",
        kind: "review",
        status: "open",
        source: "claude-code",
        title: "A draft",
        text: "The draft.",
      }),
    plan_item: (s) => s.plan?.items.push({ id: "P1", text: "Ship it", done: false }),
    memory: (s) =>
      s.memory.push({
        slug: "pricing",
        title: "Pricing",
        updated: "2027-01-05",
        facts: "- 24 euros.",
      }),
    agent: (s) =>
      s.agents.push({
        slug: "juno",
        role: "growth-seo",
        name: "Juno",
        room: "growth",
        goal: "3 articles",
        metric: { source: "files", key: "articles" },
        budget: { monthly_eur: 0 },
        skills: [],
        connections: [],
        job: "Write.",
      } as SyncedState["agents"][number]),
  };
  const before = (): SyncedState => ({
    ...empty(),
    company: {
      name: "Lumen",
      offer: "",
      audience: "",
      stage: 3,
      numbers: {},
      voice: "Plain",
      notes: "",
    } as unknown as SyncedState["company"] & object,
    plan: plan(),
  });
  const make = (...changes: ((s: SyncedState) => void)[]): SyncedState => {
    const state = structuredClone(before());
    for (const change of changes) change(state);
    return state;
  };
  const share = (s: SyncedState): void => void s.decisions.push(D6);
  const round = (state: SyncedState, from = before()): Pending => ({
    ...pendingWith(run("Mine.")),
    sent: diffStates(from, state) as RecordChange[],
    read: state,
    state,
  });
  const pull = (state: SyncedState, held: number[] = []) => ({
    ...pullWith(run("Mine.")),
    state,
    held: { decisions: held, nextSeq: {} },
  });

  it("names every kind of record a round can add", () => {
    const kinds: SyncRecord["kind"][] = diffStates(before(), make(...Object.values(ADDED))).flatMap(
      (c) => (c.after === undefined ? [] : [c.after.kind]),
    );
    expect([...new Set(kinds)].sort()).toEqual(Object.keys(ADDED).sort());
  });

  it.each(Object.keys(ADDED))("a shared decision alone does not carry a new %s", (kind) => {
    const add = ADDED[kind];
    if (add === undefined) throw new Error(kind);
    const sent = round(make(share, add));
    expect(pendingTaken(sent, pull(make(share)))).toBe(false);
    expect(pendingTaken(sent, pull(make(share, add)))).toBe(true);
  });

  it("nor a changed record or a removal", () => {
    const edits: ((s: SyncedState) => void)[] = [
      (s) => s.company && (s.company.voice = "Kind"),
      (s) => s.memory[0] && (s.memory[0].facts += "\n- 29 euros."),
      (s) => s.runs[0] && (s.runs[0].text += "\n\nMore."),
      (s) => s.plan?.items[0] && (s.plan.items[0].done = true),
      (s) => void (s.parked = []),
    ];
    const start = make(...Object.values(ADDED).slice(1));
    for (const edit of edits) {
      const after = structuredClone(start);
      share(after);
      edit(after);
      const without = structuredClone(start);
      share(without);
      const sent = round(after, start);
      expect(pendingTaken(sent, pull(without)), String(edit)).toBe(false);
      expect(pendingTaken(sent, pull(after)), String(edit)).toBe(true);
    }
  });

  it("holds what the Desk did to the records since", () => {
    const sent = round(make(share, ...Object.values(ADDED)));
    const now = make(share, ...Object.values(ADDED));
    const [card] = now.desk;
    const [first] = now.runs;
    const [topic] = now.memory;
    const item = now.plan?.items[0];
    const [idea] = now.parked;
    if (!card || !first || !topic || !item || !idea) throw new Error("incomplete");
    card.status = "done";
    first.text += "\n\n### Result";
    topic.facts += "\n- 29 euros.";
    topic.updated = "2027-01-06";
    item.done = true;
    idea.status = "dropped";
    expect(pendingTaken(sent, pull(now))).toBe(true);
  });

  it("allows only what a legitimate change takes out of the state: an older week's plan, and a settled report", () => {
    const item = ADDED.plan_item;
    const mine = ADDED.run;
    const report = ADDED.decision;
    if (!item || !mine || !report) throw new Error("incomplete");
    const nextWeek = (s: SyncedState): void => void (s.plan = plan("2027-01-11"));
    expect(pendingTaken(round(make(mine, item)), pull(make(mine, nextWeek)))).toBe(true);
    expect(pendingTaken(round(make(mine, report)), pull(make(mine), [7]))).toBe(true);
    // Neither proves the round: without another record of it there, it is sent again.
    expect(pendingTaken(round(make(item)), pull(make(nextWeek)))).toBe(false);
    expect(pendingTaken(round(make(report, item)), pull(make(nextWeek), [7]))).toBe(false);
    // In the same week a missing item is missing.
    expect(pendingTaken(round(make(mine, item)), pull(make(mine)))).toBe(false);
  });
});
