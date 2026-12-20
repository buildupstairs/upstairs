import {
  appendConflicts,
  NOTE,
  renderAgent,
  renderCompany,
  renderDecisions,
  renderDesk,
  renderMemory,
  renderParked,
  renderRuns,
  HeldNumbersSchema,
  RecordChangeSchema,
  sameIdentity,
  sameValue,
  stateRecords,
  SyncedStateSchema,
  type ConflictEntry,
  type HeldNumbers,
  type RecordChange,
  type SyncedState,
  type SyncPull,
  type SyncRecord,
} from "@upstairs/core";
import { z } from "zod";

// `.upstairs/pending.json` (A6, QAS-15): a round's carry, written before its POST or import, so a
// round the server took survives an answer that never arrived (a timeout after the commit) and
// a process that stopped before it wrote the files. The next sync reads it under the lock after
// its GET: when the server's state holds every change the round sent, the round is finished
// from it and is never merged and sent again; when it does not, the server never took the
// round, the file goes and a normal round sends the changes. It holds the company's state and
// the founder's notes, as base.json does, and never the token.

export const PENDING_FILE = "pending.json";

/** What a finished round reports: an import, or a sync that sent `sent` changes. */
export type PendingDone =
  { kind: "imported"; company: string | undefined } | { kind: "synced"; sent: number };

/** The round as the next sync needs it. `rests_on` is the revision the POST rested on. */
export type Pending = {
  version: 1;
  id: string;
  origin: string;
  company_id: string;
  rests_on: number;
  /** The changes the POST sent; for an import, none (the import sent `state`). */
  op: "sync" | "import";
  sent: RecordChange[];
  read: SyncedState;
  state: SyncedState;
  held: HeldNumbers;
  entries: ConflictEntry[];
  done: PendingDone;
};

const EntrySchema = z
  .object({
    record: z.string(),
    won: z.enum(["database", "files"]),
    message: z.string(),
    lost: z.string().optional(),
    date: z.string(),
  })
  .strict()
  .transform((e): ConflictEntry => {
    const out: ConflictEntry = { record: e.record, won: e.won, message: e.message, date: e.date };
    if (e.lost !== undefined) out.lost = e.lost;
    return out;
  });

const DoneSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("imported"), company: z.string().optional() }).strict(),
  z.object({ kind: z.literal("synced"), sent: z.number().int().min(0) }).strict(),
]);

const PendingSchema = z
  .object({
    version: z.literal(1),
    id: z.string().regex(/^[0-9a-f]{16}$/),
    origin: z.string().min(1),
    company_id: z.uuid(),
    rests_on: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    op: z.enum(["sync", "import"]),
    sent: z.array(RecordChangeSchema),
    read: SyncedStateSchema,
    state: SyncedStateSchema,
    held: HeldNumbersSchema,
    entries: z.array(EntrySchema),
    done: DoneSchema,
  })
  .strict();

/** The pending round as JSON. */
export function renderPending(pending: Pending): string {
  return `${JSON.stringify(pending, null, 2)}\n`;
}

/** The pending round, or null when the text is not one: the caller drops the file. */
export function parsePending(text: string): Pending | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const read = PendingSchema.safeParse(raw);
  if (!read.success) return null;
  const { done, ...rest } = read.data;
  // Entries that would not render are no notes this sync can write.
  try {
    appendConflicts(undefined, rest.entries);
  } catch {
    return null;
  }
  const out: Pending = {
    ...rest,
    done: done.kind === "synced" ? done : { kind: "imported", company: done.company },
  };
  return out;
}

/**
 * Whether a record the round added is on the server under the key it was sent with (number,
 * code or id) and is that very record: core's identity of a numbered record (identity.ts), the
 * fields nobody edits later, so what the Desk did to it since does not count.
 */
function addedHeld(sent: SyncRecord, now: SyncRecord | undefined): boolean {
  return now !== undefined && sameIdentity(sent, now);
}

/** The kinds whose new records take a number the database draws: the ones a resend doubles. */
const NUMBERED = new Set<SyncRecord["kind"]>(["decision", "idea", "plan_item", "card", "run"]);

/**
 * Whether the server took the pending round. apply_sync runs as one transaction, so the round
 * was taken whole or not at all. A revision that has not moved since the round rested on it
 * took nothing. A round that added numbered records: every added decision must be on the server
 * as it was sent (decisions are append-only: nobody rewords or discards one later, so a taken
 * round always passes), and without added decisions any one added idea, plan item, card or run
 * as it was sent (addedHeld) proves it, whatever the Desk did to it since: a resend would double
 * it. A round without additions is taken when the state holds every change as it was sent; when
 * the Desk changed one since, the round counts as not taken and the normal round sends it
 * again, which is a conflict like any other (the database wins, the file's value goes to a note)
 * and doubles nothing. A removal holds when the record is gone or, for a card (the server
 * dismisses cards, never deletes them), closed. An import is taken when the state holds each
 * record it sent.
 */
export function pendingTaken(pending: Pending, pull: SyncPull): boolean {
  if (pull.revision <= pending.rests_on) return false;
  const records = new Map(stateRecords(pull.state).map((r) => [r.key, r]));
  if (pending.op === "import") {
    return stateRecords(pending.state).every((r) => {
      const now = records.get(r.key);
      return now !== undefined && sameValue(now, r);
    });
  }
  const added = pending.sent.flatMap((c) =>
    c.before === undefined && c.after !== undefined && NUMBERED.has(c.after.kind) ? [c.after] : [],
  );
  const decisions = added.filter((r) => r.kind === "decision");
  if (decisions.length > 0) return decisions.every((r) => addedHeld(r, records.get(r.key)));
  if (added.length > 0) return added.some((r) => addedHeld(r, records.get(r.key)));
  return pending.sent.every((change) => {
    const now = records.get(change.key);
    if (change.after !== undefined) return now !== undefined && sameValue(now, change.after);
    if (now === undefined) return true;
    return now.kind === "card" && now.value.status !== "open";
  });
}

/** A record as its file holds it, for a note's losing version. */
function recordText(record: SyncRecord): string {
  const body = (text: string): string => text.replace(/^# [^\n]*\n\n/, "");
  switch (record.kind) {
    case "company":
      return renderCompany(record.value);
    case "agent":
      return renderAgent(record.value);
    case "memory":
      return renderMemory(record.value);
    case "decision":
      return body(renderDecisions([record.value]));
    case "idea":
      return body(renderParked([record.value]));
    case "card":
      return body(renderDesk([record.value]));
    case "run":
      return body(renderRuns([record.value]));
    case "plan_item":
      return record.value.text;
    case "plan":
      return JSON.stringify(record.value);
  }
}

/**
 * The notes of a taken round's records that the pulled state no longer holds: the Desk removed
 * them before this sync. The round's base is its merged state, so the normal round then removes
 * them from the files too; each gets a note with the file's version, so none leaves without a
 * word. A plan or plan item of a week the state no longer shows is history, not removed.
 */
export function goneEntries(pending: Pending, pull: SyncPull, date: string): ConflictEntry[] {
  const keys = new Set(stateRecords(pull.state).map((r) => r.key));
  const week = pull.state.plan?.week_start;
  return pending.sent.flatMap((change): ConflictEntry[] => {
    const sent = change.after;
    if (sent === undefined || keys.has(change.key) || sent.kind === "company") return [];
    if (sent.kind === "plan" && sent.value.week_start !== week) return [];
    if (sent.kind === "plan_item" && sent.week_start !== week) return [];
    return [
      {
        record: change.key,
        won: "database",
        message: NOTE.goneAfterSend,
        lost: recordText(sent),
        date,
      },
    ];
  });
}
