import { describe, expect, it } from "vitest";
import type { Run, SyncedState } from "@upstairs/core";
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
