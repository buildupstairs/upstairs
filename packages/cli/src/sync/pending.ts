import {
  appendConflicts,
  decisionStatus,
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

/** Whether the founder's yes to this very report stands on the server, under its new number. */
function confirmedSince(sent: SyncRecord, pull: SyncPull): boolean {
  if (sent.kind !== "decision") return false;
  const { id, text } = sent.value;
  return pull.state.decisions.some((d) => d.source === `upstairs desk ${id}` && d.text === text);
}

/**
 * Whether the founder may have settled an added report since (row 6): the server holds its number
 * without showing it, and did not when the round was sent. No proof by itself, since another
 * device's report can have taken the number and gone. Only a report is ever settled.
 */
function maybeSettled(sent: SyncRecord, pending: Pending, pull: SyncPull): boolean {
  if (sent.kind !== "decision" || decisionStatus(sent.value) !== "reported") return false;
  const number = Number(sent.value.id.slice(1));
  return (
    (pull.held.decisions ?? []).includes(number) &&
    !(pending.held.decisions ?? []).includes(number) &&
    !pull.state.decisions.some((d) => d.id === sent.value.id)
  );
}

/** The kinds whose new records take a number the database draws: identity.ts says which is which. */
const NUMBERED = new Set<SyncRecord["kind"]>(["decision", "idea", "plan_item", "card", "run"]);
/** The texts a tool or the Desk only adds to: one that goes on from what was sent holds it. */
const GROWS = new Set(["text", "facts"]);

/** Whether `now` holds the value a round gave a field, or for a growing text, goes on from it. */
function holdsField(kind: SyncRecord["kind"], field: string, sent: unknown, now: unknown): boolean {
  if (sameValue(sent, now)) return true;
  if (typeof sent !== "string" || typeof now !== "string") return false;
  if (kind === "memory" && field === "updated") return now >= sent;
  const grows = GROWS.has(field) && (kind === "memory" || kind === "card" || kind === "run");
  return grows && now.startsWith(sent.trimEnd());
}

/** Whether the server's record holds each of these fields as the round sent them. */
function holdsFields(sent: SyncRecord, now: SyncRecord | undefined, fields: string[]): boolean {
  if (now === undefined || now.kind !== sent.kind) return false;
  const sentValue = sent.value as Record<string, unknown>;
  const nowValue = now.value as Record<string, unknown>;
  return fields.every((f) => holdsField(sent.kind, f, sentValue[f], nowValue[f]));
}

/** Whether the server holds one change of a round, whatever the Desk added to the record since. */
function changeHeld(change: RecordChange, now: SyncRecord | undefined, pull: SyncPull): boolean {
  const { before, after } = change;
  // A removal: gone, or a card, which the server dismisses and never deletes.
  if (after === undefined) {
    return now === undefined || (now.kind === "card" && now.value.status !== "open");
  }
  if (before === undefined) {
    if (NUMBERED.has(after.kind)) return addedHeld(after, now) || confirmedSince(after, pull);
    return holdsFields(after, now, Object.keys(after.value));
  }
  const old = before.value as Record<string, unknown>;
  const value = after.value as Record<string, unknown>;
  const fields = [...new Set([...Object.keys(old), ...Object.keys(value)])];
  const changed = fields.filter((f) => !sameValue(old[f], value[f]));
  return holdsFields(after, now, changed);
}

/**
 * Whether a legitimate change since can have taken a record of the round out of the pulled
 * state, so that its absence says nothing either way. There are two: the state shows one week,
 * so a plan or an item of an older week is not in it (call 233), and the founder can have
 * settled a report (maybeSettled). The server never deletes a card, and an idea, a run, a topic
 * or an agent that another computer's files removed is not told from one that never arrived.
 */
function maybeGone(change: RecordChange, pending: Pending, pull: SyncPull): boolean {
  const record = change.after ?? change.before;
  if (record === undefined) return false;
  const week =
    record.kind === "plan"
      ? record.value.week_start
      : record.kind === "plan_item"
        ? record.week_start
        : undefined;
  if (week !== undefined) return week < (pull.state.plan?.week_start ?? "");
  return change.before === undefined && maybeSettled(record, pending, pull);
}

/**
 * Whether the server took the pending round. apply_sync runs as one transaction, so the round
 * was taken whole or not at all, but one record that is there proves nothing: two computers can
 * hold it through git, and the other one sent it. So every change of the round must be there
 * (changeHeld), but for one a legitimate change can have removed since (maybeGone), and at least
 * one must be there. Whenever that is not certain, the round counts as not taken: the files take
 * its numbers (knownState), and the normal round sends what the server does not hold. A field the
 * Desk changed since is a conflict like any other with its note, and nothing leaves the files
 * that the server never had. A revision that has not moved since the round rested on it took nothing.
 * An import is taken when the state holds each record it sent.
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
  const held = pending.sent.map((change) => changeHeld(change, records.get(change.key), pull));
  return (
    held.includes(true) &&
    pending.sent.every((change, i) => held[i] || maybeGone(change, pending, pull))
  );
}

/**
 * Whether the server holds a change exactly as the round sent it, or settled it since. An added
 * record it holds with other fields counts as not known: the next merge knows it by its identity
 * and notes what differs.
 */
function changeKnown(change: RecordChange, now: SyncRecord | undefined, pull: SyncPull): boolean {
  const { before, after } = change;
  if (before !== undefined || after === undefined || !NUMBERED.has(after.kind)) {
    return changeHeld(change, now, pull);
  }
  return holdsFields(after, now, Object.keys(after.value)) || confirmedSince(after, pull);
}

const LISTS = {
  agent: "agents",
  memory: "memory",
  decision: "decisions",
  idea: "parked",
  card: "desk",
  run: "runs",
} as const satisfies Partial<Record<SyncRecord["kind"], keyof SyncedState>>;

/** The list with `entry` in the place of the entry of its key, or without that entry. */
function withEntry<T>(list: T[], keyOf: (entry: T) => string, key: string, entry?: T): T[] {
  const rest = list.filter((e) => keyOf(e) !== key);
  return entry === undefined ? rest : [...rest, entry];
}

/** The state before one change of a round, as the server held the record then. */
function undone(state: SyncedState, { before, after }: RecordChange): SyncedState {
  const record = before ?? after;
  if (record === undefined) return state;
  const { company: _company, plan: _plan, ...lists } = state;
  if (record.kind === "company") {
    return {
      ...state,
      ...(before === undefined ? { company: undefined } : { company: record.value }),
    };
  }
  if (record.kind === "plan") {
    if (before === undefined) return { ...state, plan: undefined };
    return { ...state, plan: { ...record.value, items: state.plan?.items ?? [] } };
  }
  if (record.kind === "plan_item") {
    if (state.plan?.week_start !== record.week_start) return state;
    const entry = before === undefined ? undefined : record.value;
    const items = withEntry(state.plan.items, (i) => i.id, record.value.id, entry);
    return { ...state, plan: { ...state.plan, items } };
  }
  const name = LISTS[record.kind];
  type Entry = { id?: string; code?: string; slug?: string };
  const keyOf = (e: Entry): string => e.id ?? e.code ?? e.slug ?? "";
  const entry = before === undefined ? undefined : (record.value as Entry);
  const list = withEntry(lists[name] as Entry[], keyOf, keyOf(record.value), entry);
  return { ...state, [name]: list };
}

/**
 * What the server is known to have of a round that does not count as taken: the state the round
 * merged with, and each of its changes that stands there now. As the base of the next merge it
 * leaves the rest of the round as the files' own changes, to be sent, under the numbers the
 * round gave; `held` are the changes that stand. Undefined when there is nothing to go on: the
 * revision has not moved, so the server took nothing, or the round was an import.
 */
export function knownState(
  pending: Pending,
  pull: SyncPull,
): { state: SyncedState; held: RecordChange[] } | undefined {
  if (pull.revision <= pending.rests_on || pending.op === "import") return undefined;
  const records = new Map(stateRecords(pull.state).map((r) => [r.key, r]));
  const held = pending.sent.filter((c) => changeKnown(c, records.get(c.key), pull));
  const open = pending.sent.filter((c) => !held.includes(c));
  return { state: open.reduce(undone, pending.state), held };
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
export function goneEntries(sent: RecordChange[], pull: SyncPull, date: string): ConflictEntry[] {
  const keys = new Set(stateRecords(pull.state).map((r) => r.key));
  const week = pull.state.plan?.week_start;
  return sent.flatMap((change): ConflictEntry[] => {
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
