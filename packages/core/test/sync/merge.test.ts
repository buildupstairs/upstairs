import { describe, expect, it } from "vitest";
import { parseAgent, renderAgent } from "../../src/agent.ts";
import { parseCompany, renderCompany } from "../../src/company.ts";
import { parseDecisions, renderDecisions } from "../../src/decisions.ts";
import { parseDesk, renderDesk } from "../../src/desk.ts";
import { appendFact, parseMemory, renderMemory } from "../../src/memory.ts";
import { parseParked, renderParked } from "../../src/parked.ts";
import { parsePlan, renderPlan, type Plan } from "../../src/plan.ts";
import { questionOf } from "../../src/question.ts";
import type { Result } from "../../src/result.ts";
import { renderConflicts } from "../../src/sync-conflicts.ts";
import { parseRuns, renderRuns } from "../../src/runs.ts";
import { mergeState, NOTE, type MergeResult, type RemoteState } from "../../src/sync/merge.ts";
import { sameDecision } from "../../src/sync/identity.ts";
import type { SyncedState } from "../../src/sync/records.ts";
import { baseState, clone } from "./fixture.ts";

function edit(state: SyncedState, change: (s: SyncedState) => void): SyncedState {
  const copy = clone(state);
  change(copy);
  return copy;
}

function must<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.issues.map((i) => i.message).join("; "));
  return result.value;
}

/** The state as its files would read back: rendered, then parsed. */
function throughFiles(state: SyncedState): SyncedState {
  const out: SyncedState = {
    agents: state.agents.map((a) =>
      must(parseAgent(renderAgent(a), `upstairs/agents/${a.slug}.md`)),
    ),
    memory: state.memory.map((m) =>
      must(parseMemory(renderMemory(m), `upstairs/memory/${m.slug}.md`)),
    ),
    decisions: must(parseDecisions(renderDecisions(state.decisions), "upstairs/decisions.md")),
    parked: must(parseParked(renderParked(state.parked), "upstairs/parked.md")),
    desk: must(parseDesk(renderDesk(state.desk), "upstairs/desk.md")),
    runs: must(parseRuns(renderRuns(state.runs), "upstairs/runs.md")),
  };
  if (state.company) out.company = must(parseCompany(renderCompany(state.company), "c.md"));
  if (state.plan) out.plan = must(parsePlan(renderPlan(state.plan), "p.md"));
  return out;
}

/**
 * The next sync after `result`: the files hold the merged state, and the
 * database took the file side's changes. It must change nothing.
 */
function expectSettled(result: MergeResult, held: RemoteState["held"] = {}): void {
  const files = throughFiles(result.state);
  expect(files).toEqual(result.state);
  const again = mergeState(result.state, files, { ...clone(result.state), held });
  expect(again.notes).toEqual([]);
  expect(again.toRemote).toEqual([]);
  expect(again.toFiles).toEqual([]);
  expect(again.renumbered).toEqual([]);
  expect(again.state).toEqual(result.state);
}

const ids = (list: { id: string }[]): string[] => list.map((e) => e.id);

describe("mergeState: one side only", () => {
  it("takes the change of the side that changed it and writes no note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      if (s.company) s.company.voice = "Plain, warm, short";
      s.plan?.items.push({ id: "P5", text: "Ship the invoice export", done: false });
    });
    const remote = edit(base, (s) => {
      const juno = s.agents[0];
      if (juno) juno.goal = "4 articles live this week";
      const card = s.desk[0];
      if (card) card.status = "done";
    });
    const result = mergeState(base, local, remote);
    expect(result.notes).toEqual([]);
    expect(result.state.company?.voice).toBe("Plain, warm, short");
    expect(result.state.agents[0]?.goal).toBe("4 articles live this week");
    expect(result.state.desk[0]?.status).toBe("done");
    expect(ids(result.state.plan?.items ?? [])).toEqual(["P1", "P2", "P3", "P4", "P5"]);
    expect(result.toRemote.map((c) => c.key)).toEqual(["company.md", "plan.md 2026-11-16 P5"]);
    expect(result.toFiles.map((c) => c.key)).toEqual(["agents/juno.md", "desk.md G07"]);
    expectSettled(result);
  });

  it("merges different fields of one record changed on both sides without a note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      if (s.company) s.company.offer = "Bookkeeping for studios";
    });
    const remote = edit(base, (s) => {
      if (s.company) s.company.audience = "Studios";
    });
    const result = mergeState(base, local, remote);
    expect(result.notes).toEqual([]);
    expect(result.state.company?.offer).toBe("Bookkeeping for studios");
    expect(result.state.company?.audience).toBe("Studios");
    expectSettled(result);
  });

  it("takes a deletion made on one side only", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.memory = [];
    });
    const remote = edit(base, (s) => {
      s.runs = [];
    });
    const result = mergeState(base, local, remote);
    expect(result.notes).toEqual([]);
    expect(result.state.memory).toEqual([]);
    expect(result.state.runs).toEqual([]);
    expect(result.toRemote).toEqual([
      { key: "memory/customers.md", before: expect.anything(), after: undefined },
    ]);
    expectSettled(result);
  });

  it("changes nothing when nothing changed", () => {
    const base = baseState();
    const result = mergeState(base, clone(base), clone(base));
    expect(result.state).toEqual(base);
    expect(result.notes).toEqual([]);
    expect(result.toRemote).toEqual([]);
    expect(result.toFiles).toEqual([]);
  });
});

describe("mergeState: decisions (spec 7.2, the database wins)", () => {
  it("renumbers the file's new decision when the database added the same number", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.decisions.push({
        id: "D7",
        date: "2026-11-20",
        origin: "founder",
        source: "claude-code",
        text: "From the files.",
      });
    });
    const remote = edit(base, (s) => {
      s.decisions.push({
        id: "D7",
        date: "2026-11-20",
        origin: "founder",
        source: "desk",
        text: "From the Desk.",
      });
    });
    const result = mergeState(base, local, remote);
    expect(result.state.decisions.slice(-2)).toEqual([
      { id: "D7", date: "2026-11-20", origin: "founder", source: "desk", text: "From the Desk." },
      {
        id: "D8",
        date: "2026-11-20",
        origin: "founder",
        source: "claude-code",
        text: "From the files.",
      },
    ]);
    expect(result.notes).toEqual([
      {
        record: "decisions.md D7",
        won: "database",
        message: "D7 from your files is now D8, because your Desk already holds that number.",
      },
    ]);
    expect(result.renumbered).toEqual([{ record: "decisions.md D7", from: "D7", to: "D8" }]);
    expect(result.toRemote.map((c) => c.key)).toEqual(["decisions.md D8"]);
    expectSettled(result);
  });

  it("keeps the database's text of a decision the files edited, and notes the file's text", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      const d = s.decisions[1];
      if (d) d.text = "Decision 2, edited in the file.";
    });
    const result = mergeState(base, local, clone(base));
    expect(result.state.decisions[1]?.text).toBe("Decision 2.");
    expect(result.notes).toEqual([
      {
        record: "decisions.md D2",
        won: "database",
        message:
          "A recorded decision does not change, so your Desk's version stays. Your files' version is below.",
        lost: "Decision 2, edited in the file.",
      },
    ]);
    // Decisions are append-only on the server (call 350): nothing is sent.
    expect(result.toRemote).toEqual([]);
    expect(result.toFiles.map((c) => c.key)).toEqual(["decisions.md D2"]);
    expectSettled(result);
  });

  it("keeps the database's text when both sides edited a decision", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      const d = s.decisions[2];
      if (d) d.text = "File text.";
    });
    const remote = edit(base, (s) => {
      const d = s.decisions[2];
      if (d) d.text = "Database text.";
    });
    const result = mergeState(base, local, remote);
    expect(result.state.decisions[2]?.text).toBe("Database text.");
    expect(result.notes).toHaveLength(1);
    expect(result.notes[0]?.lost).toBe("File text.");
    expect(result.toRemote).toEqual([]);
    expectSettled(result);
  });

  it("takes a decision change the database made when the files kept it, with no note", () => {
    const base = baseState();
    const remote = edit(base, (s) => {
      const d = s.decisions[0];
      if (d) d.text = "Changed upstairs.";
    });
    const result = mergeState(base, clone(base), remote);
    expect(result.notes).toEqual([]);
    expect(result.state.decisions[0]?.text).toBe("Changed upstairs.");
    expect(result.toRemote).toEqual([]);
  });

  it("puts back a decision the files removed, with a note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.decisions.splice(3, 1);
    });
    const result = mergeState(base, local, clone(base));
    expect(ids(result.state.decisions)).toEqual(["D1", "D2", "D3", "D4", "D5", "D6"]);
    expect(result.notes).toEqual([
      {
        record: "decisions.md D4",
        won: "database",
        message:
          "Your files removed this decision. A recorded decision stays, so upstairs put it back in your files.",
      },
    ]);
    expect(result.toRemote).toEqual([]);
    expectSettled(result);
  });

  it("never sends a change to a decision the database already holds", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      for (const d of s.decisions) d.text = `${d.text} Edited.`;
      s.decisions.splice(0, 1);
    });
    const remote = edit(base, (s) => {
      const d = s.decisions[5];
      if (d) d.source = "desk";
    });
    const result = mergeState(base, local, remote);
    const touched = result.toRemote.filter(
      (c) => c.before?.kind === "decision" || c.after?.kind === "decision",
    );
    expect(touched).toEqual([]);
    expect(result.state.decisions).toEqual(remote.decisions);
  });
});

describe("mergeState: discarded decisions (call 238)", () => {
  it("never reuses a number the database holds as a discarded decision", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.decisions.push({
        id: "D7",
        date: "2026-11-21",
        origin: "founder",
        source: "claude-code",
        text: "New in the files.",
      });
    });
    // The database discarded D7 (an undone Desk choice): readState leaves it out.
    const remote: RemoteState = { ...clone(base), held: { decisions: [7] } };
    const result = mergeState(base, local, remote);
    expect(ids(result.state.decisions)).toEqual(["D1", "D2", "D3", "D4", "D5", "D6", "D8"]);
    expect(result.notes).toEqual([
      {
        record: "decisions.md D7",
        won: "database",
        message: "D7 from your files is now D8, because your Desk already holds that number.",
      },
    ]);
    expectSettled(result, { decisions: [7] });
  });

  it("takes a decision the database discarded out of the files", () => {
    const base = baseState();
    const remote: RemoteState = {
      ...edit(base, (s) => {
        s.decisions.pop();
      }),
      held: { decisions: [6] },
    };
    const result = mergeState(base, clone(base), remote);
    expect(ids(result.state.decisions)).toEqual(["D1", "D2", "D3", "D4", "D5"]);
    expect(result.notes).toEqual([]);
  });

  it("notes the file's text when the database discarded a decision the files edited", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      const d = s.decisions[5];
      if (d) d.text = "Edited.";
    });
    const remote: RemoteState = {
      ...edit(base, (s) => {
        s.decisions.pop();
      }),
      held: { decisions: [6] },
    };
    const result = mergeState(base, local, remote);
    expect(ids(result.state.decisions)).toEqual(["D1", "D2", "D3", "D4", "D5"]);
    expect(result.notes).toEqual([
      {
        record: "decisions.md D6",
        won: "database",
        message: NOTE.decisionGone,
        lost: "## D6 · 2026-11-02 · founder\nsource: interview\n\nEdited.\n",
      },
    ]);
  });

  it("numbers ideas, runs and cards above what the database holds", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.parked.push({ ...clone(base.parked[0]!), id: "I2", text: "File idea." });
      s.runs.push({ ...clone(base.runs[0]!), id: "A2", text: "File run." });
      s.desk.unshift({ ...clone(base.desk[0]!), code: "G08", title: "File card" });
    });
    const remote: RemoteState = {
      ...clone(base),
      held: { parked: [2, 3], runs: [2], nextSeq: { growth: 10 } },
    };
    const result = mergeState(base, local, remote);
    expect(ids(result.state.parked)).toEqual(["I1", "I4"]);
    expect(ids(result.state.runs)).toEqual(["A1", "A3"]);
    expect(result.state.desk.map((c) => c.code)).toEqual(["G10", "G07", "P12"]);
    expect(result.notes.map((n) => n.message)).toEqual([
      "I2 from your files is now I4, because your Desk already holds that number.",
      "G08 from your files is now G10, because your Desk already holds that number.",
      "A2 from your files is now A3, because your Desk already holds that number.",
    ]);
  });
});

describe("mergeState: plan items (the Desk's plan edits win)", () => {
  it("keeps the Desk's P5 and gives the file's P5 the next number", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.plan?.items.push({ id: "P5", text: "From the file", done: false });
      s.plan?.items.push({ id: "P6", text: "Also from the file", done: false });
    });
    const remote = edit(base, (s) => {
      s.plan?.items.push({ id: "P5", text: "From the Desk", done: false });
    });
    const result = mergeState(base, local, remote);
    // The files' new items keep the files' order.
    expect(result.state.plan?.items.slice(4)).toEqual([
      { id: "P5", text: "From the Desk", done: false },
      { id: "P7", text: "From the file", done: false },
      { id: "P6", text: "Also from the file", done: false },
    ]);
    expect(result.notes).toEqual([
      {
        record: "plan.md 2026-11-16 P5",
        won: "database",
        message: "P5 from your files is now P7, because your Desk already holds that number.",
      },
    ]);
    expectSettled(result);
  });

  it("points a new card of the files at its renumbered plan item", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.plan?.items.push({ id: "P5", text: "From the file", done: false });
      s.desk.unshift({ ...clone(base.desk[0]!), code: "G08", plan_item: "P5" });
    });
    const remote = edit(base, (s) => {
      s.plan?.items.push({ id: "P5", text: "From the Desk", done: false });
    });
    const result = mergeState(base, local, remote);
    expect(result.state.desk[0]?.plan_item).toBe("P6");
  });

  it("takes a plan item edited in the file and untouched on the Desk, with no note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      const item = s.plan?.items[1];
      if (item) item.text = "Call six trial users";
    });
    const remote = edit(base, (s) => {
      const item = s.plan?.items[0];
      if (item) item.done = true;
    });
    const result = mergeState(base, local, remote);
    expect(result.notes).toEqual([]);
    expect(result.state.plan?.items[1]?.text).toBe("Call six trial users");
    expect(result.state.plan?.items[0]?.done).toBe(true);
    expectSettled(result);
  });

  it("keeps the Desk's change of a plan item both sides changed, with a note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      const item = s.plan?.items[2];
      if (item) item.text = "Fix the form in the file";
    });
    const remote = edit(base, (s) => {
      const item = s.plan?.items[2];
      if (item) item.text = "Fix the form on the Desk";
    });
    const result = mergeState(base, local, remote);
    expect(result.state.plan?.items[2]?.text).toBe("Fix the form on the Desk");
    expect(result.notes).toEqual([
      {
        record: "plan.md 2026-11-16 P3",
        won: "database",
        message: "Your Desk's version stays. Your files' version is below.",
        lost: "Fix the form in the file",
      },
    ]);
    expectSettled(result);
  });

  it("takes the plan of the later week whole", () => {
    const base = baseState();
    const next = {
      week_start: "2026-11-23",
      small_minutes: 30,
      items: [{ id: "P1", text: "Next week's first item", done: false }],
      notes: "",
    };
    const local = edit(base, (s) => {
      s.plan = clone(next);
    });
    const remote = edit(base, (s) => {
      const item = s.plan?.items[0];
      if (item) item.done = true;
    });
    const later = mergeState(base, local, remote);
    expect(later.state.plan).toEqual(next);
    // What the Desk changed in the old week is not in the new one, so a note keeps it.
    expect(later.notes).toEqual([
      {
        record: "plan.md 2026-11-16",
        won: "files",
        message:
          "Your files hold the plan for the week of 2026-11-23, a later week, so it is the plan now. Your Desk's plan for the week of 2026-11-16 changed since your last sync, and that change is not in the new week. Your Desk's plan is below.",
        lost: renderPlan(remote.plan!),
      },
    ]);
    // The Desk's line ends: the note takes no carriage return (a browser sends CRLF).
    const crlf = edit(remote, (s) => {
      s.plan!.notes = "One\r\nTwo\r\n";
    });
    const [note] = mergeState(base, local, crlf).notes;
    expect(note?.lost).toContain("One\nTwo\n");
    expect(renderConflicts([{ ...note!, date: "2026-11-23" }])).not.toContain("\r");
    // No note when the Desk still holds the old week as this folder last saw it.
    expect(mergeState(base, local, base).notes).toEqual([]);
    // The new week comes as additions only: last week's plan stays in the database.
    expect(later.toRemote.map((c) => [c.key, c.before, c.after?.kind])).toEqual([
      ["plan.md 2026-11-23", undefined, "plan"],
      ["plan.md 2026-11-23 P1", undefined, "plan_item"],
    ]);
    expectSettled(later);

    // The other way round: the database moved on, the files edited the old week.
    const edited = edit(base, (s) => {
      const item = s.plan?.items[3];
      if (item) item.text = "Write the pricing page today";
    });
    const moved = edit(base, (s) => {
      s.plan = clone(next);
    });
    const earlier = mergeState(base, edited, moved);
    expect(earlier.state.plan).toEqual(next);
    expect(earlier.toRemote).toEqual([]);
    expect(earlier.notes).toEqual([
      {
        record: "plan.md 2026-11-16",
        won: "database",
        message:
          "Your Desk holds the plan for the week of 2026-11-23, a later week, so it replaces your files' plan for the week of 2026-11-16. Your files' plan is below.",
        lost: renderPlan(edited.plan!),
      },
    ]);
  });
});

describe("mergeState: a week switch", () => {
  it("never changes or removes an older week's items, and the next sync is a no-op", () => {
    const base = baseState();
    const next: Plan = {
      week_start: "2026-11-23",
      small_minutes: 30,
      items: [
        { id: "P1", text: "Next week's first item", done: false },
        { id: "P2", text: "Next week's second item", done: false },
      ],
      notes: "",
    };
    const local = edit(base, (s) => {
      s.plan = clone(next);
    });
    // The Desk marked last week's P1 done meanwhile.
    const remote = edit(base, (s) => {
      s.plan!.items[0]!.done = true;
    });
    const result = mergeState(base, local, remote);
    for (const change of result.toRemote) {
      expect(change.before).toBeUndefined();
      const after = change.after;
      if (after?.kind === "plan") expect(after.value.week_start).toBe("2026-11-23");
      if (after?.kind === "plan_item") expect(after.week_start).toBe("2026-11-23");
    }
    expect(result.toRemote).toHaveLength(3);

    // The database now holds both weeks and shows the latest; the files hold the new plan.
    const second = mergeState(result.state, throughFiles(result.state), clone(result.state));
    expect(second.toRemote).toEqual([]);
    expect(second.toFiles).toEqual([]);
    expect(second.notes).toEqual([]);
  });
});

describe("mergeState: skills (the files win)", () => {
  it("keeps the file's skills list when both sides changed it, with a note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.agents[0]!.skills = ["seo-brief", "writing-rules", "article-writing"];
    });
    const remote = edit(base, (s) => {
      s.agents[0]!.skills = ["seo-brief"];
    });
    const result = mergeState(base, local, remote);
    expect(result.state.agents[0]?.skills).toEqual([
      "seo-brief",
      "writing-rules",
      "article-writing",
    ]);
    expect(result.notes).toEqual([
      {
        record: "agents/juno.md",
        won: "files",
        message: "Your files' version stays. Your Desk's version is below.",
        lost: "skills:\n  - seo-brief\n",
      },
    ]);
    expect(result.toRemote.map((c) => c.key)).toEqual(["agents/juno.md"]);
    expectSettled(result);
  });

  it("counts a skills change as a change to its agent", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.agents[0]!.skills = ["seo-brief"];
    });
    const result = mergeState(base, local, clone(base));
    expect(result.notes).toEqual([]);
    expect(result.toRemote.map((c) => c.key)).toEqual(["agents/juno.md"]);
  });
});

describe("mergeState: other records (the database wins, question 2)", () => {
  type Row = {
    name: string;
    record: string;
    change: (s: SyncedState, side: "file" | "db") => void;
    read: (s: SyncedState) => unknown;
    lost: string;
  };
  const rows: Row[] = [
    {
      name: "a company field",
      record: "company.md",
      change: (s, side) => {
        s.company!.voice = side === "file" ? "File voice" : "Database voice";
      },
      read: (s) => s.company?.voice,
      lost: "File voice",
    },
    {
      name: "an agent field other than skills",
      record: "agents/juno.md",
      change: (s, side) => {
        s.agents[0]!.goal = side === "file" ? "File goal" : "Database goal";
      },
      read: (s) => s.agents[0]?.goal,
      lost: "File goal",
    },
    {
      name: "a card's status",
      record: "desk.md G07",
      change: (s, side) => {
        s.desk[0]!.status = side === "file" ? "dismissed" : "done";
      },
      read: (s) => s.desk[0]?.status,
      lost: "dismissed",
    },
    {
      name: "an idea's status",
      record: "parked.md I1",
      change: (s, side) => {
        s.parked[0]!.status = side === "file" ? "dropped" : "done";
      },
      read: (s) => s.parked[0]?.status,
      lost: "dropped",
    },
    {
      name: "a run",
      record: "runs.md A1",
      change: (s, side) => {
        s.runs[0]!.output = side === "file" ? "file.md" : "database.md";
        s.runs[0]!.task = side === "file" ? "File task" : "Database task";
      },
      read: (s) => [s.runs[0]?.output, s.runs[0]?.task],
      lost: "output: file.md\ntask: File task\n",
    },
  ];

  for (const row of rows) {
    it(`keeps the database's version of ${row.name} both sides changed`, () => {
      const base = baseState();
      const local = edit(base, (s) => row.change(s, "file"));
      const remote = edit(base, (s) => row.change(s, "db"));
      const result = mergeState(base, local, remote);
      expect(row.read(result.state)).toEqual(row.read(remote));
      expect(result.notes).toEqual([
        {
          record: row.record,
          won: "database",
          message: "Your Desk's version stays. Your files' version is below.",
          lost: row.lost,
        },
      ]);
      expect(result.toRemote).toEqual([]);
      expectSettled(result);
    });
  }

  it("writes no note when both sides made the same change", () => {
    const base = baseState();
    const change = (s: SyncedState): void => {
      s.company!.voice = "Same";
    };
    const result = mergeState(base, edit(base, change), edit(base, change));
    expect(result.notes).toEqual([]);
    expect(result.toRemote).toEqual([]);
    expect(result.toFiles).toEqual([]);
  });
});

describe("mergeState: appends (call 352)", () => {
  it("keeps both facts appended to a memory topic, the database's first, with no note", () => {
    const base = baseState();
    const topic = base.memory[0]!;
    const local = edit(base, (s) => {
      s.memory[0] = appendFact(topic, "customers", "- From the files.", "2026-11-21");
    });
    const remote = edit(base, (s) => {
      s.memory[0] = appendFact(topic, "customers", "- From the database.", "2026-11-20");
    });
    const result = mergeState(base, local, remote);
    expect(result.notes).toEqual([]);
    expect(result.state.memory[0]).toEqual({
      slug: "customers",
      title: "Customers",
      updated: "2026-11-21",
      facts: "- Fourteen studios pay today.\n- From the database.\n- From the files.\n",
    });
    expectSettled(result);
  });

  it("keeps both blocks appended to a card's text and a run's text", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.desk[0]!.text += "\n\n### Result, files\n\nFile block.";
      s.runs[0]!.text += "\n\nFile block.";
    });
    const remote = edit(base, (s) => {
      s.desk[0]!.text += "\n\n### Result, desk\n\nDesk block.";
      s.runs[0]!.text += "\n\nDesk block.";
    });
    const result = mergeState(base, local, remote);
    expect(result.notes).toEqual([]);
    expect(result.state.desk[0]?.text).toBe(
      "The draft is ready for your read.\n\n### Result, desk\n\nDesk block.\n\n### Result, files\n\nFile block.",
    );
    expect(result.state.runs[0]?.text).toBe("Drafted the article.\n\nDesk block.\n\nFile block.");
    expectSettled(result);
  });

  it("keeps both facts of a topic both sides created", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.memory.push(appendFact(undefined, "pricing", "- File fact.", "2026-11-21"));
    });
    const remote = edit(base, (s) => {
      s.memory.push(appendFact(undefined, "pricing", "- Database fact.", "2026-11-21"));
    });
    const result = mergeState(base, local, remote);
    expect(result.notes).toEqual([]);
    expect(result.state.memory[1]?.facts).toBe("- Database fact.\n- File fact.\n");
    expect(result.state.memory.map((m) => m.slug)).toEqual(["customers", "pricing"]);
  });

  it("keeps the database's topic when both sides edited inside the base text", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.memory[0]!.facts = "- Fifteen studios pay today.\n";
    });
    const remote = edit(base, (s) => {
      s.memory[0]!.facts = "- Sixteen studios pay today.\n";
    });
    const result = mergeState(base, local, remote);
    expect(result.state.memory[0]?.facts).toBe("- Sixteen studios pay today.\n");
    expect(result.notes).toEqual([
      {
        record: "memory/customers.md",
        won: "database",
        message: "Your Desk's version stays. Your files' version is below.",
        lost: "- Fifteen studios pay today.\n",
      },
    ]);
    expectSettled(result);
  });

  it("does not count an edit of the last line as an append", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.runs[0]!.text = "Drafted the article twice.";
    });
    const remote = edit(base, (s) => {
      s.runs[0]!.text += "\n\nDesk block.";
    });
    const result = mergeState(base, local, remote);
    expect(result.state.runs[0]?.text).toBe("Drafted the article.\n\nDesk block.");
    expect(result.notes.map((n) => n.record)).toEqual(["runs.md A1"]);
  });
});

describe("mergeState: a deletion against a change", () => {
  it("keeps the database's change of a record the files removed, with a note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.desk.splice(0, 1);
      s.agents = [];
    });
    const remote = edit(base, (s) => {
      s.desk[0]!.status = "done";
      s.agents[0]!.goal = "Database goal";
    });
    const result = mergeState(base, local, remote);
    expect(result.state.desk[0]?.status).toBe("done");
    expect(result.state.agents[0]?.goal).toBe("Database goal");
    const message =
      "Your files removed this, and your Desk changed it, so your Desk's version is back in your files.";
    expect(result.notes).toEqual([
      { record: "agents/juno.md", won: "database", message },
      { record: "desk.md G07", won: "database", message },
    ]);
    expectSettled(result);
  });

  it("keeps the file's change of a record the database removed, with a note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.runs[0]!.text += "\n\nMore.";
    });
    const remote = edit(base, (s) => {
      s.runs = [];
    });
    const result = mergeState(base, local, remote);
    expect(result.state.runs).toEqual(local.runs);
    expect(result.notes).toEqual([
      {
        record: "runs.md A1",
        won: "files",
        message:
          "Your Desk removed this, and your files changed it, so your files' version stays and goes back to your Desk.",
      },
    ]);
    expect(result.toRemote.map((c) => c.key)).toEqual(["runs.md A1"]);
    expectSettled(result);
  });
});

describe("mergeState: a missing company.md", () => {
  it("keeps the database's company, so the file is written back, and sends nothing", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      delete s.company;
    });
    const result = mergeState(base, local, clone(base));
    expect(result.state.company).toEqual(base.company);
    expect(result.toRemote).toEqual([]);
    expect(result.toFiles.map((c) => [c.key, c.before === undefined])).toEqual([
      ["company.md", true],
    ]);
    expect(result.notes).toEqual([]);
    expectSettled(result);
  });

  it("keeps the files' company when the database read none, and sends it as a change", () => {
    const base = baseState();
    const remote = edit(base, (s) => {
      delete s.company;
    });
    const result = mergeState(base, clone(base), remote);
    expect(result.state.company).toEqual(base.company);
    expect(result.toRemote.map((c) => c.key)).toEqual(["company.md"]);
    expect(result.toFiles).toEqual([]);
  });
});

describe("mergeState: no base (a first sync on a second machine)", () => {
  it("counts every differing record as changed on both sides", () => {
    const remote = baseState();
    const local = edit(remote, (s) => {
      s.company!.voice = "File voice";
      s.plan!.items.push({ id: "P5", text: "From the file", done: false });
      s.memory[0]!.facts += "- From the files.\n";
      s.agents[0]!.skills = ["seo-brief"];
      s.decisions.push({
        id: "D7",
        date: "2026-11-21",
        origin: "founder",
        source: "claude-code",
        text: "New here.",
      });
    });
    remote.plan!.items.push({ id: "P5", text: "From the Desk", done: false });
    remote.desk[1]!.status = "done";

    const result = mergeState(null, local, remote);
    expect(result.state.company?.voice).toBe("Plain, warm");
    expect(result.state.plan?.items[4]).toEqual({ id: "P5", text: "From the Desk", done: false });
    // Two items under one number with other words are two items: the file's is renumbered.
    expect(result.state.plan?.items[5]).toEqual({ id: "P6", text: "From the file", done: false });
    expect(result.state.plan?.items).toHaveLength(6);
    // Without a base, an addition cannot be told from an edit: the database wins.
    expect(result.state.memory[0]?.facts).toBe("- Fourteen studios pay today.\n");
    expect(result.state.agents[0]?.skills).toEqual(["seo-brief"]);
    expect(result.state.desk[1]?.status).toBe("done");
    expect(ids(result.state.decisions)).toContain("D7");
    expect(result.notes.map((n) => [n.record, n.won])).toEqual([
      ["company.md", "database"],
      ["plan.md 2026-11-16 P5", "database"],
      ["agents/juno.md", "files"],
      ["memory/customers.md", "database"],
      ["desk.md P12", "database"],
    ]);
    expectSettled(result);
  });

  it("writes no note for a record only one side holds, since no version is lost", () => {
    const empty: SyncedState = {
      agents: [],
      memory: [],
      decisions: [],
      parked: [],
      desk: [],
      runs: [],
    };
    // A fresh empty folder takes the database's state, a first push of the files takes theirs.
    const down = mergeState(null, empty, baseState());
    expect(down.notes).toEqual([]);
    expect(down.state).toEqual(baseState());
    expect(down.toRemote).toEqual([]);
    const up = mergeState(null, baseState(), { ...empty });
    expect(up.notes).toEqual([]);
    expect(up.state).toEqual(baseState());
    expect(up.toFiles).toEqual([]);
  });

  it("writes no note for a record both sides hold alike", () => {
    const result = mergeState(null, baseState(), baseState());
    expect(result.notes).toEqual([]);
    expect(result.toRemote).toEqual([]);
    expect(result.toFiles).toEqual([]);
  });

  it("drops a file decision whose number the database discarded", () => {
    const remote: RemoteState = {
      ...edit(baseState(), (s) => {
        s.decisions.pop();
      }),
      held: { decisions: [6] },
    };
    const result = mergeState(null, baseState(), remote);
    expect(ids(result.state.decisions)).toEqual(["D1", "D2", "D3", "D4", "D5"]);
    // The whole entry, as decisions.md held it: it leaves the files.
    expect(result.notes.map((n) => [n.record, n.won, n.lost])).toEqual([
      [
        "decisions.md D6",
        "database",
        "## D6 · 2026-11-02 · founder\nsource: interview\n\nDecision 6.\n",
      ],
    ]);
  });
});

describe("mergeState: one record both sides hold that this machine's base lacks (files shared by git)", () => {
  // Machine B made the record and synced; machine A took B's files through git; the server then
  // changed it. A's base lacks it, both sides hold it under one number: it is one record.
  const CARD = {
    code: "G08",
    date: "2026-11-10",
    kind: "review" as const,
    status: "open" as const,
    agent: "juno",
    source: "run 2026-11-10",
    title: "Second draft is ready",
    text: "The second draft is ready.",
  };
  const RUN = {
    id: "A2",
    date: "2026-11-10",
    status: "done" as const,
    agent: "juno",
    source: "claude-code",
    task: "Draft the second article",
    text: "Drafted it.",
  };
  const IDEA = {
    id: "I2",
    date: "2026-11-10",
    status: "open" as const,
    agent: "juno",
    plan_week: "2026-11-16",
    reason: "later",
    text: "A newsletter.",
  };

  function shared(change: (local: SyncedState, remote: SyncedState) => void): MergeResult {
    const base = baseState();
    const local = clone(base);
    const remote = clone(base);
    change(local, remote);
    return mergeState(base, local, remote);
  }

  it("a card the server closed since is one card, the database's status wins with a note", () => {
    const result = shared((local, remote) => {
      local.desk.unshift({ ...CARD });
      remote.desk.unshift({ ...CARD, status: "done" });
    });
    expect(result.state.desk.map((c) => [c.code, c.status])).toEqual([
      ["G08", "done"],
      ["G07", "open"],
      ["P12", "open"],
    ]);
    expect(result.renumbered).toEqual([]);
    expect(result.toRemote).toEqual([]);
    expect(result.notes.map((n) => [n.record, n.won])).toEqual([["desk.md G08", "database"]]);
    expectSettled(result);
  });

  it("a run that gained a result block is one run, the database's text wins with a note", () => {
    const result = shared((local, remote) => {
      local.runs.push({ ...RUN });
      remote.runs.push({
        ...RUN,
        output: "https://lumen.example/blog/2",
        text: "Drafted it.\n\nPublished.",
      });
    });
    expect(result.state.runs.map((r) => r.id)).toEqual(["A1", "A2"]);
    expect(result.state.runs[1]?.text).toBe("Drafted it.\n\nPublished.");
    expect(result.renumbered).toEqual([]);
    expect(result.toRemote).toEqual([]);
    expect(result.notes.map((n) => [n.record, n.won])).toEqual([["runs.md A2", "database"]]);
    expectSettled(result);
  });

  it("an idea the Desk answered is one idea, the database's status wins with a note", () => {
    const result = shared((local, remote) => {
      local.parked.push({ ...IDEA });
      remote.parked.push({ ...IDEA, status: "dropped" });
    });
    expect(result.state.parked.map((p) => [p.id, p.status])).toEqual([
      ["I1", "open"],
      ["I2", "dropped"],
    ]);
    expect(result.renumbered).toEqual([]);
    expect(result.notes.map((n) => [n.record, n.won])).toEqual([["parked.md I2", "database"]]);
    expectSettled(result);
  });

  it("a plan item the Desk marked done is one item, the database's done wins with a note", () => {
    const result = shared((local, remote) => {
      local.plan!.items.push({ id: "P5", text: "Ship the export", done: false });
      remote.plan!.items.push({ id: "P5", text: "Ship the export", done: true });
    });
    expect(result.state.plan?.items.map((i) => i.id)).toEqual(["P1", "P2", "P3", "P4", "P5"]);
    expect(result.state.plan?.items[4]).toEqual({ id: "P5", text: "Ship the export", done: true });
    expect(result.renumbered).toEqual([]);
    expect(result.notes.map((n) => [n.record, n.won])).toEqual([
      ["plan.md 2026-11-16 P5", "database"],
    ]);
    expectSettled(result);
  });

  it("a decision both hold alike is one decision, with no note", () => {
    const D7 = {
      id: "D7",
      date: "2026-11-10",
      origin: "founder" as const,
      source: "x",
      text: "Same.",
    };
    const result = shared((local, remote) => {
      local.decisions.push({ ...D7 });
      remote.decisions.push({ ...D7 });
    });
    expect(ids(result.state.decisions)).toEqual(["D1", "D2", "D3", "D4", "D5", "D6", "D7"]);
    expect(result.notes).toEqual([]);
  });

  it("a card under the same code with another title is another card: the file's is renumbered", () => {
    const result = shared((local, remote) => {
      local.desk.unshift({ ...CARD, title: "Another card" });
      remote.desk.unshift({ ...CARD, status: "done" });
    });
    expect(result.state.desk.map((c) => [c.code, c.title])).toEqual([
      ["G09", "Another card"],
      ["G08", "Second draft is ready"],
      ["G07", "Blog draft is ready"],
      ["P12", "Pick the first integration"],
    ]);
    expect(result.notes.map((n) => n.message)).toEqual([NOTE.renumbered("G08", "G09")]);
  });
});

describe("mergeState: no base, one number both sides added on their own (call 353)", () => {
  it("renumbers the file's decision, with no 'recorded decision' note", () => {
    const remote = edit(baseState(), (s) => {
      s.decisions.push({
        id: "D7",
        date: "2026-11-10",
        origin: "founder",
        source: "desk",
        text: "Desk.",
      });
    });
    const local = edit(baseState(), (s) => {
      s.decisions.push({
        id: "D7",
        date: "2026-11-11",
        origin: "founder",
        source: "claude-code",
        text: "File.",
      });
    });
    const result = mergeState(null, local, remote);
    expect(result.state.decisions.slice(-2).map((d) => [d.id, d.text])).toEqual([
      ["D7", "Desk."],
      ["D8", "File."],
    ]);
    expect(result.notes.map((n) => n.message)).toEqual([NOTE.renumbered("D7", "D8")]);
    expectSettled(result);
  });

  it("renumbers the file's run, card and idea", () => {
    const remote = edit(baseState(), (s) => {
      s.runs.push({
        id: "A2",
        date: "2026-11-10",
        status: "done",
        source: "desk",
        task: "Desk run",
        text: "x",
      });
      s.desk.unshift({
        code: "G08",
        date: "2026-11-10",
        kind: "review",
        status: "open",
        source: "desk",
        title: "Desk card",
        text: "x",
      });
      s.parked.push({
        id: "I2",
        date: "2026-11-10",
        status: "open",
        plan_week: "2026-11-16",
        reason: "later",
        text: "Desk idea.",
      });
    });
    const local = edit(baseState(), (s) => {
      s.runs.push({
        id: "A2",
        date: "2026-11-11",
        status: "done",
        source: "files",
        task: "File run",
        text: "y",
      });
      s.desk.unshift({
        code: "G08",
        date: "2026-11-11",
        kind: "review",
        status: "open",
        source: "files",
        title: "File card",
        text: "y",
      });
      s.parked.push({
        id: "I2",
        date: "2026-11-11",
        status: "open",
        plan_week: "2026-11-16",
        reason: "later",
        text: "File idea.",
      });
    });
    const result = mergeState(null, local, remote);
    expect(result.state.runs.map((r) => [r.id, r.task])).toEqual([
      ["A1", "Draft the pricing article"],
      ["A2", "Desk run"],
      ["A3", "File run"],
    ]);
    expect(result.state.desk.slice(0, 2).map((c) => [c.code, c.title])).toEqual([
      ["G09", "File card"],
      ["G08", "Desk card"],
    ]);
    expect(result.state.parked.map((p) => [p.id, p.text])).toEqual([
      ["I1", "A rate calculator."],
      ["I2", "Desk idea."],
      ["I3", "File idea."],
    ]);
    expect(result.notes.map((n) => n.message).sort()).toEqual([
      NOTE.renumbered("A2", "A3"),
      NOTE.renumbered("G08", "G09"),
      NOTE.renumbered("I2", "I3"),
    ]);
    expectSettled(result);
  });
});

describe("mergeState: a card the files removed (desk.md keeps every card with its status)", () => {
  it("an open card is dismissed and stays in the files, dismissed, with a note", () => {
    const base = baseState();
    const local = edit(base, (s) => {
      s.desk.splice(0, 1);
    });
    const result = mergeState(base, local, clone(base));
    expect(result.state.desk.map((c) => [c.code, c.status])).toEqual([
      ["G07", "dismissed"],
      ["P12", "open"],
    ]);
    // The Desk gets a status change, never a removal; the file gets the card back, dismissed.
    expect(
      result.toRemote.map((c) => [c.key, c.before !== undefined, c.after !== undefined]),
    ).toEqual([["desk.md G07", true, true]]);
    expect(result.toFiles.map((c) => c.key)).toEqual(["desk.md G07"]);
    expect(result.notes).toEqual([
      // The files' removal is what lands, as the card's dismissal.
      { record: "desk.md G07", won: "files", message: NOTE.cardStays },
    ]);
    expectSettled(result);
  });

  it("a closed card stays as it was and is back in the files, with a note, and nothing is sent", () => {
    const base = edit(baseState(), (s) => {
      s.desk[1]!.status = "done";
    });
    const local = edit(base, (s) => {
      s.desk.splice(1, 1);
    });
    const result = mergeState(base, local, clone(base));
    expect(result.state.desk.map((c) => [c.code, c.status])).toEqual([
      ["G07", "open"],
      ["P12", "done"],
    ]);
    expect(result.toRemote).toEqual([]);
    expect(result.toFiles.map((c) => c.key)).toEqual(["desk.md P12"]);
    expect(result.notes).toEqual([
      { record: "desk.md P12", won: "database", message: NOTE.cardStays },
    ]);
    expectSettled(result);
  });
});

describe("mergeState: final review, narrow fix", () => {
  it("no base: an edited decision is the same decision, the database wins with a note, nothing is renumbered", () => {
    const remote = baseState();
    const local = edit(remote, (s) => {
      s.decisions[2]!.text += " (edited)";
    });
    const result = mergeState(null, local, remote);
    expect(ids(result.state.decisions)).toEqual(["D1", "D2", "D3", "D4", "D5", "D6"]);
    expect(result.state.decisions[2]?.text).toBe("Decision 3.");
    expect(result.renumbered).toEqual([]);
    expect(result.toRemote).toEqual([]);
    expect(result.notes).toEqual([
      {
        record: "decisions.md D3",
        won: "database",
        message: NOTE.decisionKept,
        lost: "Decision 3. (edited)",
      },
    ]);
    expectSettled(result);
  });

  it("no base: a decision under one number with another date is an independent add, renumbered", () => {
    const remote = baseState();
    const local = edit(remote, (s) => {
      s.decisions[5] = { ...s.decisions[5]!, date: "2026-11-20", text: "Another decision." };
    });
    const result = mergeState(null, local, remote);
    expect(result.state.decisions.slice(-2).map((d) => [d.id, d.text])).toEqual([
      ["D6", "Decision 6."],
      ["D7", "Another decision."],
    ]);
    expect(result.notes.map((n) => n.message)).toEqual([NOTE.renumbered("D6", "D7")]);
    expectSettled(result);
  });

  it("two runs of one task, day, agent and source with other texts are two runs", () => {
    const base = baseState();
    const run = {
      id: "A2",
      date: "2026-11-10",
      status: "done" as const,
      agent: "juno",
      source: "claude-code",
      task: "Draft the second article",
    };
    const local = edit(base, (s) => {
      s.runs.push({ ...run, text: "Drafted the first version." });
    });
    const remote = edit(base, (s) => {
      s.runs.push({ ...run, text: "Drafted another one." });
    });
    const result = mergeState(base, local, remote);
    expect(result.state.runs.map((r) => [r.id, r.text])).toEqual([
      ["A1", "Drafted the article."],
      ["A2", "Drafted another one."],
      ["A3", "Drafted the first version."],
    ]);
    expect(result.notes.map((n) => n.message)).toEqual([NOTE.renumbered("A2", "A3")]);
  });
});

// Row 6 (decision 793): an old reported decision is confirmed where it stands, so only its
// `confirmed` changes.
describe("mergeState: a decision that got its yes in place", () => {
  const report = {
    id: "D7",
    date: "2026-12-21",
    origin: "founder" as const,
    source: "claude-code",
    text: "We write to agencies first.",
  };
  const yes = { ...report, confirmed: "founder" as const };
  const withReport = (s: SyncedState): SyncedState => edit(s, (c) => c.decisions.push(report));
  const withYes = (s: SyncedState): SyncedState => edit(s, (c) => c.decisions.push(yes));

  it("is one decision with the one it was", () => {
    expect(sameDecision(report, yes)).toBe(true);
    expect(sameDecision(report, { ...yes, text: "We write to freelancers first." })).toBe(false);
    expect(sameDecision(report, { ...yes, source: "codex" })).toBe(false);
  });

  it("reaches the files of the computer that synced it, with no note", () => {
    const base = withReport(baseState());
    const result = mergeState(base, clone(base), withYes(baseState()));
    expect(result.state.decisions.at(-1)).toEqual(yes);
    expect(result.notes).toEqual([]);
    expect(result.toRemote).toEqual([]);
    expectSettled(result);
  });

  it("does not come back from an old folder shared by git whose base lacks it", () => {
    for (const base of [baseState(), null]) {
      const result = mergeState(base, withReport(baseState()), withYes(baseState()));
      expect(result.state.decisions.filter((d) => d.text === report.text)).toEqual([yes]);
      expect(result.renumbered).toEqual([]);
      expect(result.toRemote).toEqual([]);
      // The files say nothing the Desk does not: no conflict to note.
      expect(result.notes).toEqual([]);
      expectSettled(result);
    }
  });

  it("is never confirmed by the files: the database's word stays, with a note", () => {
    const result = mergeState(baseState(), withYes(baseState()), withReport(baseState()));
    expect(result.state.decisions.at(-1)).toEqual(report);
    expect(result.toRemote).toEqual([]);
    expect(result.notes).toEqual([
      expect.objectContaining({ record: "decisions.md D7", won: "database" }),
    ]);
  });
});

// Every yes and no to a report makes a number the database holds and its state does not show
// (a yes supersedes the entry, a no discards it). A first sync on this computer sees the number,
// never the words, so the entry itself says whether it may go back to the Desk.
describe("mergeState: a first sync onto a number the Desk settled", () => {
  const D1 = { id: "D1", date: "2027-01-04", origin: "founder" as const };
  const only = (...decisions: SyncedState["decisions"]): SyncedState => ({
    ...baseState(),
    decisions,
  });
  const desk = (decisions: SyncedState["decisions"], held: number[]): RemoteState => ({
    ...only(...decisions),
    held: { decisions: held },
  });
  // The Desk's D1 was a report, and its yes is D2 now.
  const D2 = { ...D1, id: "D2", source: "upstairs desk D1", text: "The trial lasts 14 days." };

  it("renumbers and sends the founder's own decision, which has nothing to do with the settled one", () => {
    const own = [
      { ...D1, origin: "rule" as const, source: "CLAUDE.md", confirmed: "founder" as const },
      // An old report the founder confirmed in the files.
      { ...D1, source: "claude-code", confirmed: "founder" as const },
      { ...D1, source: "upstairs team accept" },
      // A later report the founder confirmed in the files: no Desk knows of it.
      { ...D1, source: "upstairs desk D9" },
    ].map((d) => ({ ...d, text: "We only sell to agencies." }));
    for (const mine of own) {
      const result = mergeState(null, only(mine), desk([D2], [1]));
      expect(result.state.decisions, mine.source).toEqual([D2, { ...mine, id: "D3" }]);
      expect(result.toRemote.map((c) => c.key)).toEqual(["decisions.md D3"]);
      expect(result.notes.map((n) => n.message)).toEqual([NOTE.renumbered("D1", "D3")]);
      expectSettled(result, { decisions: [1] });
    }
  });

  it("never brings back a report: the Desk may have settled this very one", () => {
    const report = { ...D1, source: "claude-code", text: "The trial lasts 14 days." };
    for (const [remote, held] of [
      [[D2], [1]],
      [[], [1]],
    ] as const) {
      const result = mergeState(null, only(report), desk([...remote], [...held]));
      expect(result.state.decisions).toEqual(remote);
      expect(result.toRemote).toEqual([]);
      expect(result.notes).toEqual([
        {
          record: "decisions.md D1",
          won: "database",
          message: NOTE.decisionGone,
          lost: "## D1 · 2027-01-04 · founder\nsource: claude-code\n\nThe trial lasts 14 days.\n",
        },
      ]);
    }
  });

  it("never brings back a choice the founder took back on the Desk", () => {
    const choice = { ...D1, id: "D3", source: "upstairs desk G01", text: "Agencies." };
    expect(mergeState(null, only(choice), desk([D2], [1, 3])).state.decisions).toEqual([D2]);
    // A yes he took back: its report waits on the Desk again, or was settled another way since.
    const yes = { ...D1, id: "D3", source: "upstairs desk D1", text: "Agencies." };
    const waits = { ...D1, source: "claude-code", text: "Agencies." };
    for (const remote of [desk([waits], [3]), desk([], [1, 3])]) {
      const result = mergeState(null, only(yes), remote);
      expect(result.state.decisions).toEqual(remote.decisions);
      expect(result.toRemote).toEqual([]);
    }
  });

  it("sends no second copy of a decision the Desk shows under another number", () => {
    const mine = {
      ...D1,
      origin: "rule" as const,
      source: "CLAUDE.md",
      confirmed: "founder" as const,
    };
    const own = { ...mine, text: "We only sell to agencies." };
    const result = mergeState(null, only(own), desk([D2, { ...own, id: "D3" }], [1]));
    expect(result.state.decisions).toEqual([D2, { ...own, id: "D3" }]);
    expect(result.toRemote).toEqual([]);
  });

  it("says only what is true of each of these cases in the note", () => {
    expect(NOTE.decisionGone).not.toMatch(/discarded/);
    expect(NOTE.decisionGone).toContain("another decision had the number");
  });
});

// Two computers hold one entry through git, and the Desk had its number: the first sync gave it
// a new one, and the second cannot know that, so it stands there twice. The note says so.
describe("mergeState: an entry that says the same as one the Desk already holds", () => {
  const mine = {
    ...{ id: "D7", date: "2027-01-05", origin: "rule" as const, source: "CLAUDE.md" },
    ...{ confirmed: "founder" as const, text: "We never send cold emails." },
  };
  const theirs = { ...mine, source: "AGENTS.md", text: "Another rule." };

  it("is noted with both numbers, and an entry with other words is not", () => {
    const local = edit(baseState(), (s) => s.decisions.push(mine));
    const remote = edit(baseState(), (s) => s.decisions.push(theirs, { ...mine, id: "D8" }));
    const result = mergeState(baseState(), local, remote);
    expect(ids(result.state.decisions).slice(-3)).toEqual(["D7", "D8", "D9"]);
    expect(result.notes).toEqual([
      expect.objectContaining({ message: NOTE.renumbered("D7", "D9") }),
      { record: "decisions.md D9", won: "files", message: NOTE.sameAs("D9", "D8") },
    ]);
    expect(NOTE.sameAs("D9", "D8")).toContain("D9 says the same as D8");
    expectSettled(result);

    const other = edit(baseState(), (s) => s.decisions.push(theirs, { ...theirs, id: "D8" }));
    expect(mergeState(baseState(), local, other).notes).toHaveLength(1);
  });

  it("is noted for a run only with the very same text", () => {
    const run = { date: "2027-01-05", status: "done" as const, source: "codex", task: "Check" };
    const local = edit(baseState(), (s) => s.runs.push({ ...run, id: "A2", text: "Fine." }));
    const at = (text: string) =>
      edit(baseState(), (s) =>
        s.runs.push({ ...run, id: "A2", task: "Else", text: "" }, { ...run, id: "A3", text }),
      );
    const messages = (text: string) =>
      mergeState(baseState(), local, at(text)).notes.map((n) => n.message);
    expect(messages("Fine.")).toContain(NOTE.sameAs("A4", "A3"));
    expect(messages("Fine.\n\n### Result")).not.toContain(NOTE.sameAs("A4", "A3"));
  });
});

describe("the question of a choice after a sync gave its card another code (2026-12-24)", () => {
  /** Each side put its own card on P04 and answered it. */
  function bothAnswered(files: string, desk: string) {
    const base = baseState();
    const side = (title: string, text: string) =>
      edit(base, (s) => {
        s.desk.unshift({
          code: "P04",
          date: "2026-11-10",
          kind: "decision",
          status: "done",
          source: "mcp",
          title,
          text: "Options:\n1. Yes: we do it.\n2. No: we wait.",
        });
        s.decisions.push({
          id: "D7",
          date: "2026-11-10",
          origin: "founder",
          source: "upstairs desk P04",
          text,
        });
      });
    const result = mergeState(base, side("Raise the price?", files), side("Ship on Friday?", desk));
    expectSettled(result);
    expect(result.renumbered).toContainEqual(expect.objectContaining({ record: "desk.md P04" }));
    const { decisions, desk: cards } = result.state;
    return decisions
      .filter((d) => d.source === "upstairs desk P04")
      .map((d) => [d.text, questionOf(d, cards, decisions)]);
  }

  it("never shows the other card's question: both choices stand without one", () => {
    expect(bothAnswered("Yes: we do it.", "No: we wait.")).toEqual([
      ["No: we wait.", undefined],
      ["Yes: we do it.", undefined],
    ]);
  });
});
