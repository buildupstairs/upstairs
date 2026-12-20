import { describe, expect, it } from "vitest";
import { diffStates, stateRecords } from "../../src/sync/records.ts";
import {
  RecordChangeSchema,
  SyncPullSchema,
  SyncPushSchema,
  SyncRecordSchema,
} from "../../src/sync/wire.ts";
import { baseState, clone } from "./fixture.ts";

// The wire of /api/sync (call 350): both ends check what they receive.

const COMPANY = "3f2b8c1e-5d4a-4b6e-9a7c-1e2d3f4a5b6c";

/** As the request carries it: JSON, so an absent field is gone. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("SyncRecordSchema", () => {
  it("reads every record of a state back as itself", () => {
    for (const record of stateRecords(baseState())) {
      const read = SyncRecordSchema.safeParse(wire(record));
      expect(read.success, record.key).toBe(true);
      expect(read.data).toEqual(record);
    }
  });

  it("refuses a key that names another record, and a value its file would refuse", () => {
    const [company, plan] = stateRecords(baseState());
    expect(SyncRecordSchema.safeParse({ ...company, key: "agents/juno.md" }).success).toBe(false);
    expect(SyncRecordSchema.safeParse({ ...plan, key: "plan.md 2026-11-23" }).success).toBe(false);
    const agent = stateRecords(baseState()).find((r) => r.kind === "agent");
    expect(
      SyncRecordSchema.safeParse({ ...agent, value: { ...agent?.value, slug: "Not a slug" } })
        .success,
    ).toBe(false);
    expect(
      SyncRecordSchema.safeParse({ ...company, value: { ...company?.value, extra: 1 } }).success,
    ).toBe(false);
  });
});

describe("RecordChangeSchema", () => {
  it("reads every change diffStates gives", () => {
    const from = baseState();
    const to = clone(from);
    to.company!.voice = "Short";
    to.agents = [];
    to.runs.push({ ...clone(from.runs[0]!), id: "A2" });
    const changes = diffStates(from, to);
    expect(changes.length).toBe(3);
    for (const change of changes) {
      expect(RecordChangeSchema.parse(wire(change))).toEqual(change);
    }
  });

  it("refuses a change without a side, or with a side of another record", () => {
    const [company] = stateRecords(baseState());
    expect(RecordChangeSchema.safeParse({ key: "company.md" }).success).toBe(false);
    expect(RecordChangeSchema.safeParse({ key: "plan.md", after: company }).success).toBe(false);
  });
});

describe("SyncPushSchema", () => {
  it("takes changes on a revision, or the import of a whole state", () => {
    const from = baseState();
    const to = clone(from);
    to.company!.voice = "Short";
    const sync = { op: "sync", revision: 7, changes: diffStates(from, to) };
    expect(SyncPushSchema.parse(wire(sync))).toEqual(sync);
    const imported = { op: "import", state: baseState() };
    expect(SyncPushSchema.parse(wire(imported))).toEqual(imported);
  });

  it("refuses a body that names a company, an empty change list or a negative revision", () => {
    const changes = diffStates(baseState(), { ...baseState(), agents: [] });
    for (const body of [
      { op: "sync", revision: 7, changes, company_id: COMPANY },
      { op: "import", state: baseState(), company_id: COMPANY },
      { op: "sync", revision: 7, changes: [] },
      { op: "sync", revision: -1, changes },
      { op: "delete", revision: 7, changes },
    ]) {
      expect(SyncPushSchema.safeParse(wire(body)).success, JSON.stringify(body).slice(0, 60)).toBe(
        false,
      );
    }
  });
});

describe("SyncPullSchema", () => {
  it("reads the state, the revisions and the held numbers", () => {
    const pull = {
      company_id: COMPANY,
      revision: 12,
      state: baseState(),
      revisions: { "company.md": 3 },
      held: { decisions: [9], nextSeq: { growth: 8, product: 13 } },
    };
    expect(SyncPullSchema.parse(wire(pull))).toEqual(pull);
    expect(
      SyncPullSchema.safeParse({ ...pull, held: { decisions: [0], nextSeq: {} } }).success,
    ).toBe(false);
  });
});
