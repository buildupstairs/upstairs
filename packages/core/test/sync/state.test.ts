import { describe, expect, it } from "vitest";
import {
  BASE_FILE,
  parseBaseCopy,
  parseSyncFile,
  renderBaseCopy,
  renderSyncFile,
  SYNC_DIR,
  SYNC_FILE,
  type SyncFile,
} from "../../src/sync/state.ts";
import { baseState } from "./fixture.ts";

const sync: SyncFile = {
  version: 1,
  origin: "https://buildupstairs.com",
  company_id: "3f2b8c1e-5d4a-4b6e-9a7c-1e2d3f4a5b6c",
  revision: 42,
  synced_at: "2026-11-21T09:30:00.000Z",
};

describe(".upstairs/sync.json", () => {
  it("lives in .upstairs at the project root", () => {
    expect([SYNC_DIR, SYNC_FILE, BASE_FILE]).toEqual([".upstairs", "sync.json", "base.json"]);
  });

  it("counts the conflict notes of the last sync, for upstairs status", () => {
    const counted = { ...sync, notes: 2 };
    expect(parseSyncFile(renderSyncFile(counted))).toEqual({ ok: true, value: counted });
    expect(parseSyncFile(JSON.stringify({ ...sync, notes: -1 })).ok).toBe(false);
    expect(parseSyncFile(JSON.stringify({ ...sync, notes: 1.5 })).ok).toBe(false);
  });

  it("round-trips and holds no token", () => {
    const text = renderSyncFile(sync);
    expect(parseSyncFile(text)).toEqual({ ok: true, value: sync });
    expect(parseSyncFile(JSON.stringify({ ...sync, token: "secret" })).ok).toBe(false);
  });

  it("refuses a file that is not the sync state", () => {
    const bad = [
      "not json",
      JSON.stringify({ ...sync, version: 2 }),
      JSON.stringify({ ...sync, origin: "https://buildupstairs.com/api" }),
      JSON.stringify({ ...sync, origin: "ftp://buildupstairs.com" }),
      JSON.stringify({ ...sync, company_id: "lumen" }),
      JSON.stringify({ ...sync, revision: -1 }),
      JSON.stringify({ ...sync, revision: 1.5 }),
      JSON.stringify({ ...sync, synced_at: "yesterday" }),
    ];
    for (const text of bad) {
      const result = parseSyncFile(text);
      expect(result.ok, text).toBe(false);
      if (!result.ok) expect(result.issues[0]?.path).toBe(".upstairs/sync.json");
    }
  });
});

describe(".upstairs/base.json", () => {
  it("round-trips the base state with its revision", () => {
    const text = renderBaseCopy({ revision: 42, state: baseState() });
    expect(parseBaseCopy(text)).toEqual({ ok: true, value: { revision: 42, state: baseState() } });
  });

  it("refuses a base with an unknown key, a broken record or a key twice", () => {
    const state = baseState();
    const extra = { revision: 1, state: { ...state, owner: "x" } };
    const broken = { revision: 1, state: { ...state, decisions: [{ id: "D1" }] } };
    const twice = { revision: 1, state: { ...state, runs: [state.runs[0], state.runs[0]] } };
    for (const value of [extra, broken, twice]) {
      expect(parseBaseCopy(JSON.stringify({ version: 1, ...value })).ok).toBe(false);
    }
  });
});
