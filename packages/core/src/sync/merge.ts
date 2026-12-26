import { sameCard, sameDecision, sameIdea, samePlanItem, sameRun } from "./identity.ts";
import { stringify } from "yaml";
import { ROOM_LETTER, ROOMS, type Agent, type Room, wireAgent } from "../agent.ts";
import type { Company } from "../company.ts";
import { isConfirmed, renderDecisions, type Decision } from "../decisions.ts";
import type { DeskCard } from "../desk.ts";
import type { MemoryFile } from "../memory.ts";
import type { ParkedIdea } from "../parked.ts";
import {
  FILE_ONLY_ITEM_FIELDS,
  renderPlan,
  type Plan,
  type PlanItem,
  wireItem,
  wirePlan,
} from "../plan.ts";
import type { Run } from "../runs.ts";
import {
  COMPANY_KEY,
  diffStates,
  planHeader,
  recordKey,
  sameValue,
  type PlanHeader,
  type RecordChange,
  type SyncedState,
} from "./records.ts";

// The three-way merge of sync (calls 350 to 353). `base` is the state of the
// last sync on this machine, `local` the files, `remote` the database. Each
// record merges by its identity, field by field: a field one side changed
// takes that side; a field both sides changed alike takes it; a field both
// sides changed differently follows its rule (call 351). Every conflict
// writes a note for `upstairs/sync-conflicts.md` (call 354). Pure: no I/O.

/**
 * Numbers the database holds that its state does not show: discarded
 * decisions (call 238), and for each room the next card number (`next_seq`).
 * The numbers in the remote state count as held too.
 */
export type HeldNumbers = {
  decisions?: readonly number[];
  parked?: readonly number[];
  runs?: readonly number[];
  nextSeq?: Partial<Record<Room, number>>;
};

/** The database's side: its state, and the numbers it holds. */
export type RemoteState = SyncedState & { held?: HeldNumbers };

/** Which side's version a conflict kept. */
export type Winner = "database" | "files";

/** One conflict: the record by its key, the side that won, why, and the version that lost. */
export type ConflictNote = { record: string; won: Winner; message: string; lost?: string };

/** A file entry that took the next free number because the database held its own. */
export type Renumbered = { record: string; from: string; to: string };

export type MergeResult = {
  /** The merged state: both the files and the database become it. */
  state: SyncedState;
  /** What the database must change to hold `state`: the file side's changes. */
  toRemote: RecordChange[];
  /** What the files must change to hold `state`. */
  toFiles: RecordChange[];
  notes: ConflictNote[];
  renumbered: Renumbered[];
};

/** The words of the notes. They land in the founder's `upstairs/sync-conflicts.md`. */
export const NOTE = {
  databaseKept: "Your Desk's version stays. Your files' version is below.",
  filesKept: "Your files' version stays. Your Desk's version is below.",
  renumbered: (from: string, to: string): string =>
    `${from} from your files is now ${to}, because your Desk already holds that number.`,
  /** The Desk holds this very entry under another number, from another computer's sync. */
  sameAs: (id: string, twin: string): string =>
    `${id} says the same as ${twin}, which your Desk already held, so it is there twice.`,
  decisionKept:
    "A recorded decision does not change, so your Desk's version stays. Your files' version is below.",
  decisionBack:
    "Your files removed this decision. A recorded decision stays, so upstairs put it back in your files.",
  /**
   * The database holds the number and does not show it. The sync sees no more than that, so the
   * note names every way there: a no, a yes under a new number, an undo, another decision.
   */
  decisionGone:
    "Your Desk no longer lists this decision: it was answered or taken back there, or another decision had the number. So upstairs removed it from your files. Your files' version is below. If it should stand, ask your coding agent to record it again.",
  removedInFiles:
    "Your files removed this, and your Desk changed it, so your Desk's version is back in your files.",
  removedInDatabase:
    "Your Desk removed this, and your files changed it, so your files' version stays and goes back to your Desk.",
  /** A card the files removed: desk.md keeps every card with its status (final review, item 2). */
  cardStays:
    "Your files removed this card, but desk.md keeps every card with its status, so the card is back. If it was open, upstairs dismissed it.",
  /** A record an unfinished sync sent that the database no longer holds when the sync ends it. */
  goneAfterSend:
    "Your last sync sent this, and your Desk removed it since, so upstairs removed it from your files. Your files' version is below.",
  companyBack:
    "upstairs could not read your company.md, so your Desk's version is back in your files. Your file's text is below.",
  planWeek: (database: string, files: string): string =>
    `Your Desk holds the plan for the week of ${database}, a later week, so it replaces your files' plan for the week of ${files}. Your files' plan is below.`,
  planWeekFiles: (files: string, database: string): string =>
    `Your files hold the plan for the week of ${files}, a later week, so it is the plan now. Your Desk's plan for the week of ${database} changed since your last sync, and that change is not in the new week. Your Desk's plan is below.`,
} as const;

/**
 * How a field both sides changed differently merges (call 351):
 * `database` and `files` name the winner; `lines` and `blocks` keep both
 * additions when both sides only appended (call 352), lines with one line
 * break between them, blocks with a blank line, and else the database wins;
 * `later` takes the later date and is never a conflict.
 */
type Rule = "database" | "files" | "lines" | "blocks" | "later";

type Rules<T> = { readonly [K in keyof Required<T>]: Rule };

const COMPANY: Rules<Company> = {
  name: "database",
  offer: "database",
  audience: "database",
  stage: "database",
  numbers: "database",
  voice: "database",
  constraints: "database",
  tools: "database",
  notes: "database",
};
const PLAN: Rules<PlanHeader> = {
  week_start: "database",
  small_minutes: "database",
  quarter_goal: "database",
  notes: "database",
};
const PLAN_ITEM: Rules<PlanItem> = {
  id: "database",
  text: "database",
  agent: "database",
  // Format 2 only (rc Task 2). FOLDER_FORMAT stays 1 until plan_items holds both fields, so
  // no synced folder carries them yet; then the database wins here as for the other fields.
  done_when: "database",
  mode: "database",
  done: "database",
  // The file owns these two (plan shares per tool, 0.1.2's unknown keys): the database holds
  // neither, so mergePlan takes them off before the merge and puts the file's back after it.
  tool: "files",
  unknown: "files",
};
const AGENT: Rules<Agent> = {
  slug: "database",
  role: "database",
  name: "database",
  room: "database",
  goal: "database",
  metric: "database",
  budget: "database",
  schedule: "database",
  // Spec 7.2: files win for skills, and an agent's skills list follows the file.
  skills: "files",
  connections: "database",
  job: "database",
  // The file's own (0.1.2): taken off before the merge and put back after it, as a plan item's.
  unknown: "files",
};
const MEMORY: Rules<MemoryFile> = {
  slug: "database",
  title: "database",
  updated: "later",
  facts: "lines",
};
const DECISION: Rules<Decision> = {
  id: "database",
  date: "database",
  origin: "database",
  source: "database",
  confirmed: "database",
  text: "database",
};
const IDEA: Rules<ParkedIdea> = {
  id: "database",
  date: "database",
  status: "database",
  agent: "database",
  plan_week: "database",
  reason: "database",
  text: "database",
};
const CARD: Rules<DeskCard> = {
  code: "database",
  date: "database",
  kind: "database",
  status: "database",
  agent: "database",
  plan_item: "database",
  source: "database",
  title: "database",
  text: "blocks",
};
const RUN: Rules<Run> = {
  id: "database",
  date: "database",
  status: "database",
  agent: "database",
  plan_item: "database",
  minutes: "database",
  cost_eur: "database",
  output: "database",
  source: "database",
  task: "database",
  text: "blocks",
};

/**
 * Where a record's base comes from: `base` (the record was in the last sync),
 * `new` (there was a last sync, and the record was not in it), `none` (no
 * last sync on this machine: every differing record counts as changed on
 * both sides, call 355).
 */
type Mode = "base" | "new" | "none";

/**
 * The merge of a text both sides only appended to: the base, the database's
 * addition, then the file's (call 352). `undefined` when a side changed the
 * base text itself. A side appended when its text, trailing whitespace
 * aside, starts with the base's and goes on at a line break.
 */
export function appendMerge(
  base: string,
  remote: string,
  local: string,
  separator: string,
): string | undefined {
  const b = base.trimEnd();
  const addition = (text: string): string | undefined => {
    const t = text.trimEnd();
    if (!t.startsWith(b)) return undefined;
    const add = t.slice(b.length);
    if (b !== "" && add !== "" && !add.startsWith("\n")) return undefined;
    return add;
  };
  const r = addition(remote);
  const l = addition(local);
  if (r === undefined || l === undefined) return undefined;
  const joined = b === "" ? [r, l].filter((t) => t !== "").join(separator) : `${b}${r}${l}`;
  const tail = (text: string): string => text.slice(text.trimEnd().length);
  return `${joined}${tail(remote) || tail(local)}`;
}

/** The losing version for a note: a lone text as it is, else the fields as YAML. */
function lostText(fields: Record<string, unknown>): string {
  const entries = Object.entries(fields);
  const only = entries[0];
  if (entries.length === 1 && only !== undefined && typeof only[1] === "string") return only[1];
  const shown: Record<string, unknown> = {};
  for (const [k, v] of entries) shown[k] = v === undefined ? null : v;
  return stringify(shown, { lineWidth: 0 });
}

/** The fields where `a` and `b` differ, with `a`'s values. */
function differingFields<T extends object>(rules: Rules<T>, a: T, b: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const av = a as Record<string, unknown>;
  const bv = b as Record<string, unknown>;
  for (const field of Object.keys(rules)) {
    if (!sameValue(av[field], bv[field])) out[field] = av[field];
  }
  return out;
}

/** The merge of one record both sides hold, field by field. */
function mergeFields<T extends object>(
  rules: Rules<T>,
  mode: Mode,
  base: T | undefined,
  local: T,
  remote: T,
  record: string,
  notes: ConflictNote[],
): T {
  const b = (base ?? {}) as Record<string, unknown>;
  const l = local as Record<string, unknown>;
  const r = remote as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const lostByFiles: Record<string, unknown> = {};
  const lostByDatabase: Record<string, unknown> = {};
  for (const [field, rule] of Object.entries(rules) as [string, Rule][]) {
    const lv = l[field];
    const rv = r[field];
    let value: unknown = rv;
    if (!sameValue(lv, rv)) {
      const localChanged = mode === "none" || !sameValue(lv, b[field]);
      const remoteChanged = mode === "none" || !sameValue(rv, b[field]);
      if (!localChanged) value = rv;
      else if (!remoteChanged) value = lv;
      else if (rule === "files") {
        value = lv;
        lostByDatabase[field] = rv;
      } else if (rule === "later") {
        value = String(lv) > String(rv) ? lv : rv;
      } else {
        const merged =
          (rule === "lines" || rule === "blocks") && mode !== "none"
            ? appendMerge(
                String(b[field] ?? ""),
                String(rv ?? ""),
                String(lv ?? ""),
                rule === "lines" ? "\n" : "\n\n",
              )
            : undefined;
        if (merged !== undefined) value = merged;
        else {
          value = rv;
          lostByFiles[field] = lv;
        }
      }
    }
    if (value !== undefined) out[field] = value;
  }
  if (Object.keys(lostByFiles).length > 0) {
    notes.push({
      record,
      won: "database",
      message: NOTE.databaseKept,
      lost: lostText(lostByFiles),
    });
  }
  if (Object.keys(lostByDatabase).length > 0) {
    notes.push({ record, won: "files", message: NOTE.filesKept, lost: lostText(lostByDatabase) });
  }
  return out as T;
}

/** How one kind of record is keyed, numbered and merged. */
type Spec<T extends object> = {
  rules: Rules<T>;
  key: (entry: T) => string;
  id: (entry: T) => string;
  /** Decisions: the database wins every conflict, and an existing decision never changes from the files (call 350). */
  appendOnly?: boolean;
  /**
   * The company: its row always exists, so a side that lacks it (a missing or
   * broken company.md, a profile the database does not hold) removed nothing,
   * and the other side's version stays.
   */
  kept?: boolean;
  /** An entry as its file holds it: the note of an entry that leaves the files keeps it whole. */
  entryText?: (entry: T) => string;
  /** For numbered entries: whether the database holds this id, and the entry under a new id. */
  numbered?: {
    held: (id: string) => boolean;
    next: (entry: T) => string;
    withId: (entry: T, id: string) => T;
  };
  /**
   * For numbered entries: whether two entries under one number are one record (identity.ts).
   * A number both sides hold that this machine's base lacks (files shared by git, or a first
   * sync) is one record when it says yes, merged with no base; else the file's is renumbered.
   */
  sameIdentity?: (a: T, b: T) => boolean;
  /**
   * Decisions with no base (a first sync on this machine): the same date, origin and source is
   * the same decision, whatever its text. An edit there (an agent's, a typo fix) must never
   * become a new decision the founder did not make (principle 4): the database wins and the
   * file's text goes to the note. Another date, origin or source is an independent add.
   */
  sameWithoutBase?: (a: T, b: T) => boolean;
  /**
   * Decisions: whether the database's entry is the file's own, confirmed by the founder since
   * (decision 793). Then the file says nothing that would be lost, and no note is written.
   */
  settledSince?: (local: T, remote: T) => boolean;
  /**
   * Decisions at a first sync, on a number the database holds and does not show: whether the
   * file's entry is another decision, which goes on under the next number. Else it may be the
   * very one the founder settled there, and it leaves the files with a note.
   */
  ownOnHeld?: (entry: T) => boolean;
  /**
   * Cards: desk.md keeps every card with its status, and the server never deletes one. A card
   * the files removed and the database did not change stays in the merged state as this gives
   * it (an open card dismissed, a closed one as it was), so both sides list it alike.
   */
  closeOnRemove?: (entry: T) => T;
  /** Where the files' own new entries go: after the database's (logs), before them (the Desk), or by file name. */
  place: "tail" | "head" | "sorted";
};

/** An entry's own words; every numbered record has them. */
const textOf = (entry: object): unknown => (entry as { text?: unknown }).text;

type Context = { notes: ConflictNote[]; renumbered: Renumbered[] };

/**
 * Merges one list of records. The database's order stays (decision 252's
 * logs, call 351); the entries only the files hold follow their own order.
 */
function mergeList<T extends object>(
  spec: Spec<T>,
  hasBase: boolean,
  base: readonly T[],
  local: readonly T[],
  remote: readonly T[],
  ctx: Context,
): { list: T[]; renames: Map<string, string> } {
  const b = new Map(base.map((e) => [spec.key(e), e]));
  const l = new Map(local.map((e) => [spec.key(e), e]));
  const r = new Map(remote.map((e) => [spec.key(e), e]));
  const renames = new Map<string, string>();
  const fromRemote: T[] = [];
  const fromFiles: T[] = [];
  /** Keys whose file entry must take a new number. */
  const renumber = new Set<string>();

  for (const rv of remote) {
    const key = spec.key(rv);
    const lv = l.get(key);
    const bv = b.get(key);
    const mode: Mode = !hasBase ? "none" : bv === undefined ? "new" : "base";
    if (lv === undefined) {
      // The files lack it: removed there, or added on the database's side.
      // With no base nothing was removed, and no version is lost: the record is taken.
      if (mode === "new" || mode === "none") fromRemote.push(rv);
      else if (spec.kept && mode === "base" && sameValue(rv, bv)) fromRemote.push(rv);
      else if (spec.appendOnly) {
        fromRemote.push(rv);
        ctx.notes.push({ record: key, won: "database", message: NOTE.decisionBack });
      } else if (!sameValue(rv, bv)) {
        fromRemote.push(rv);
        ctx.notes.push({ record: key, won: "database", message: NOTE.removedInFiles });
      } else if (spec.closeOnRemove) {
        const kept = spec.closeOnRemove(rv);
        fromRemote.push(kept);
        // An open card: the files' removal is what lands, as its dismissal. A closed one: the
        // database's card stays as it was.
        const won: Winner = sameValue(kept, rv) ? "database" : "files";
        ctx.notes.push({ record: key, won, message: NOTE.cardStays });
      }
      continue;
    }
    if (sameValue(lv, rv)) {
      fromRemote.push(rv);
      continue;
    }
    if ((mode === "new" || mode === "none") && spec.numbered && spec.sameIdentity) {
      const one =
        spec.sameIdentity(lv, rv) ||
        (mode === "none" && spec.sameWithoutBase !== undefined && spec.sameWithoutBase(lv, rv));
      if (!one) {
        // Both sides added this number, each its own record: the database keeps it (call 353).
        fromRemote.push(rv);
        renumber.add(key);
        continue;
      }
      if (!spec.appendOnly) {
        // One record both sides hold that this machine's base lacks (files shared by git, or a
        // first sync): merged with no base, so a field both hold differently goes the rules'
        // way with a note.
        fromRemote.push(mergeFields(spec.rules, "none", undefined, lv, rv, key, ctx.notes));
        continue;
      }
      // A decision: the append-only rule below keeps the database's, with the file's in a note.
    }
    if (mode === "new" && spec.numbered && !spec.sameIdentity) {
      // Both sides added this number: the database keeps it (call 353).
      fromRemote.push(rv);
      renumber.add(key);
      continue;
    }
    if (spec.appendOnly) {
      fromRemote.push(rv);
      if ((mode === "none" || !sameValue(lv, bv)) && !spec.settledSince?.(lv, rv)) {
        ctx.notes.push({
          record: key,
          won: "database",
          message: NOTE.decisionKept,
          lost: lostText(differingFields(spec.rules, lv, rv)),
        });
      }
      continue;
    }
    fromRemote.push(mergeFields(spec.rules, mode, bv, lv, rv, key, ctx.notes));
  }

  for (const lv of local) {
    const key = spec.key(lv);
    if (r.has(key) && !renumber.has(key)) continue;
    const bv = b.get(key);
    const mode: Mode = !hasBase ? "none" : bv === undefined ? "new" : "base";
    const numbered = spec.numbered;
    const held = numbered !== undefined && (renumber.has(key) || numbered.held(spec.id(lv)));
    if (mode === "base") {
      // The database removed it (a decision: discarded, call 238).
      if (spec.kept && sameValue(lv, bv)) {
        fromFiles.push(lv);
        continue;
      }
      if (sameValue(lv, bv)) continue;
      if (spec.appendOnly) {
        ctx.notes.push({
          record: key,
          won: "database",
          message: NOTE.decisionGone,
          lost: spec.entryText
            ? spec.entryText(lv)
            : lostText(differingFields(spec.rules, lv, bv ?? lv)),
        });
        continue;
      }
      fromFiles.push(lv);
      ctx.notes.push({ record: key, won: "files", message: NOTE.removedInDatabase });
      continue;
    }
    if (mode === "none" && spec.appendOnly && held && !renumber.has(key) && !spec.ownOnHeld?.(lv)) {
      // A decision the database holds and does not show: settled there, or another one's number.
      ctx.notes.push({
        record: key,
        won: "database",
        message: NOTE.decisionGone,
        lost: spec.entryText
          ? spec.entryText(lv)
          : lostText(differingFields(spec.rules, lv, {} as T)),
      });
      continue;
    }
    if (held && numbered) {
      const id = numbered.next(lv);
      const moved = numbered.withId(lv, id);
      renames.set(spec.id(lv), id);
      ctx.renumbered.push({ record: key, from: spec.id(lv), to: id });
      ctx.notes.push({ record: key, won: "database", message: NOTE.renumbered(spec.id(lv), id) });
      const twin = remote.find((r) => spec.sameIdentity?.(lv, r) && textOf(lv) === textOf(r));
      if (twin !== undefined) {
        const message = NOTE.sameAs(id, spec.id(twin));
        ctx.notes.push({ record: spec.key(moved), won: "files", message });
      }
      fromFiles.push(moved);
      continue;
    }
    fromFiles.push(lv);
  }

  let list: T[];
  if (spec.place === "head") list = [...fromFiles, ...fromRemote];
  else if (spec.place === "tail") list = [...fromRemote, ...fromFiles];
  else {
    // As loadFolder lists the files: by file name, in code-unit order. The
    // key is the file's path in one folder, so it sorts the same.
    list = [...fromRemote, ...fromFiles].sort((x, y) => {
      const a = spec.key(x);
      const b = spec.key(y);
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }
  return { list, renames };
}

/** A next-number source for a log: above every number either side holds or was given. */
function counter(taken: Iterable<number>): () => number {
  let max = 0;
  for (const n of taken) if (n > max) max = n;
  return () => {
    max += 1;
    return max;
  };
}

const numberOf = (id: string): number => Number(id.slice(1));

function numberedLog<T extends object>(
  letter: string,
  rules: Rules<T>,
  keyOf: (id: string) => string,
  getId: (e: T) => string,
  setId: (e: T, id: string) => T,
  local: readonly T[],
  remote: readonly T[],
  held: readonly number[],
): Spec<T> {
  const heldSet = new Set<number>([...held, ...remote.map((e) => numberOf(getId(e)))]);
  const next = counter([...heldSet, ...local.map((e) => numberOf(getId(e)))]);
  return {
    rules,
    key: (e) => keyOf(getId(e)),
    id: getId,
    numbered: {
      held: (id) => heldSet.has(numberOf(id)),
      next: () => `${letter}${next()}`,
      withId: setId,
    },
    place: "tail",
  };
}

/** A card code's room, by its letter. */
const ROOM_OF = new Map<string, Room>(ROOMS.map((room) => [ROOM_LETTER[room], room]));

/** Card codes follow their room's `next_seq` (call 353). */
function cardSpec(local: readonly DeskCard[], remote: RemoteState): Spec<DeskCard> {
  const nextSeq = remote.held?.nextSeq ?? {};
  const codes = new Set(remote.desk.map((c) => c.code));
  const counters = new Map<string, () => number>();
  const counterFor = (letter: string): (() => number) => {
    let c = counters.get(letter);
    if (c === undefined) {
      const room = ROOM_OF.get(letter);
      const seq = room === undefined ? undefined : nextSeq[room];
      const numbers = [...remote.desk, ...local]
        .filter((card) => card.code.startsWith(letter))
        .map((card) => numberOf(card.code));
      c = counter([...numbers, ...(seq === undefined ? [] : [seq - 1])]);
      counters.set(letter, c);
    }
    return c;
  };
  return {
    rules: CARD,
    key: (c) => recordKey.card(c.code),
    id: (c) => c.code,
    sameIdentity: sameCard,
    closeOnRemove: (c) => (c.status === "open" ? { ...c, status: "dismissed" } : c),
    numbered: {
      held: (code) => {
        if (codes.has(code)) return true;
        const room = ROOM_OF.get(code.charAt(0));
        const seq = room === undefined ? undefined : nextSeq[room];
        return seq !== undefined && numberOf(code) < seq;
      },
      next: (card) => {
        const letter = card.code.charAt(0);
        return `${letter}${String(counterFor(letter)()).padStart(2, "0")}`;
      },
      withId: (card, code) => ({ ...card, code }),
    },
    place: "head",
  };
}

/**
 * The plan: the latest week is the current plan (call 233), so when the two
 * sides hold different weeks, the later week's plan comes whole. A plan of the
 * older week that changed since the last sync goes to a note, on either side. In one
 * week, the header and each item merge as records; the Desk's plan edits win
 * (spec 7.2), and a file edit the Desk did not touch stands.
 */
function mergePlan(
  base: SyncedState | null,
  local: Plan | undefined,
  remote: Plan | undefined,
  ctx: Context,
): { plan: Plan | undefined; renames: Map<string, string> } {
  const { plan, renames } = mergeWeeks(base, local, remote, ctx);
  // The plan's own unknown keys are its file's (0.1.2): they stay there, a later week included.
  if (plan === undefined || local?.unknown === undefined) return { plan, renames };
  return { plan: { ...plan, unknown: local.unknown }, renames };
}

function mergeWeeks(
  base: SyncedState | null,
  local: Plan | undefined,
  remote: Plan | undefined,
  ctx: Context,
): { plan: Plan | undefined; renames: Map<string, string> } {
  const none = new Map<string, string>();
  const lw = local?.week_start ?? "";
  const rw = remote?.week_start ?? "";
  if (local === undefined && remote === undefined) return { plan: undefined, renames: none };
  if (lw !== rw) {
    if (lw > rw) {
      // The new week was made without what the Desk changed in the old one, so a note keeps it.
      const seen = base?.plan === undefined ? undefined : wirePlan(base.plan);
      if (remote !== undefined && !sameValue(seen, wirePlan(remote))) {
        ctx.notes.push({
          record: recordKey.plan(rw),
          won: "files",
          message: NOTE.planWeekFiles(lw, rw),
          // A browser sends CRLF, and the notes file holds LF alone.
          lost: renderPlan(remote).replace(/\r\n/g, "\n"),
        });
      }
      return { plan: local, renames: none };
    }
    const unchanged = base?.plan !== undefined && sameValue(base.plan, local);
    if (local !== undefined && !unchanged) {
      ctx.notes.push({
        record: recordKey.plan(lw),
        won: "database",
        message: NOTE.planWeek(rw, lw),
        lost: renderPlan(local),
      });
    }
    return { plan: remote, renames: none };
  }
  if (local === undefined || remote === undefined) return { plan: remote ?? local, renames: none };

  const hasBase = base !== null;
  const basePlan = base?.plan?.week_start === lw ? base.plan : undefined;
  const headerMode: Mode = !hasBase ? "none" : basePlan === undefined ? "new" : "base";
  const header = mergeFields(
    PLAN,
    headerMode,
    basePlan === undefined ? undefined : planHeader(basePlan),
    planHeader(local),
    planHeader(remote),
    recordKey.plan(lw),
    ctx.notes,
  );
  // What only the file holds, by the file's item id; the merge itself sees the database's fields.
  const fileOnly = new Map(local.items.map((i) => [i.id, fileOnlyFields(i)]));
  const held = new Set(remote.items.map((i) => i.id));
  const next = counter([...remote.items, ...local.items].map((i) => numberOf(i.id)));
  const items = mergeList<PlanItem>(
    {
      rules: PLAN_ITEM,
      key: (i) => recordKey.planItem(lw, i.id),
      id: (i) => i.id,
      sameIdentity: samePlanItem,
      numbered: {
        held: (id) => held.has(id),
        next: () => `P${next()}`,
        withId: (item, id) => ({ ...item, id }),
      },
      place: "tail",
    },
    hasBase,
    (basePlan?.items ?? []).map(wireItem),
    local.items.map(wireItem),
    remote.items.map(wireItem),
    ctx,
  );
  return {
    plan: { ...header, items: withFileOnly(items.list, fileOnly, items.renames) },
    renames: items.renames,
  };
}

/** The fields of a plan item only its file holds, or nothing. */
function fileOnlyFields(item: PlanItem): Partial<PlanItem> {
  const out: Partial<PlanItem> = {};
  for (const field of FILE_ONLY_ITEM_FIELDS) {
    if (item[field] !== undefined) Object.assign(out, { [field]: item[field] });
  }
  return out;
}

/**
 * Puts the file's own fields back on the merged items, by the file's id: an item the file
 * renumbered takes its fields to its new id, and the database's item that kept the old
 * number takes none.
 */
function withFileOnly(
  items: PlanItem[],
  fileOnly: Map<string, Partial<PlanItem>>,
  renames: Map<string, string>,
): PlanItem[] {
  const fromId = new Map([...renames].map(([from, to]) => [to, from]));
  return items.map((item) => {
    const source = fromId.get(item.id) ?? (renames.has(item.id) ? undefined : item.id);
    const own = source === undefined ? undefined : fileOnly.get(source);
    return own === undefined || Object.keys(own).length === 0 ? item : { ...item, ...own };
  });
}

/** The source of a yes to a report (`upstairs desk D4`), with the report's number. */
const YES = /^upstairs desk (D([1-9][0-9]*))$/;
/** The source of a choice on a card (`upstairs desk G01`). */
const CARD_CHOICE = /^upstairs desk [A-Z][0-9]+$/;

/**
 * Whether a file's decision, on a number the Desk holds and does not show, is the founder's own
 * and cannot be what the Desk settled under that number (row 6). Only a report is ever settled,
 * so an entry the founder confirmed is another decision; a report may be the settled one, and
 * must not ask him twice. A card's choice may be one he took back on the Desk, and so may a yes
 * when its report waits there again or was settled since; a yes the Desk cannot know is his.
 */
function ownOnHeld(entry: Decision, onDesk: readonly Decision[], held: readonly number[]): boolean {
  if (!isConfirmed(entry)) return false;
  // There already, under another number.
  if (onDesk.some((d) => sameDecision(d, entry))) return false;
  const [, report, number] = YES.exec(entry.source) ?? [];
  if (report !== undefined) {
    return (
      !held.includes(Number(number)) &&
      !onDesk.some((d) => d.id === report && d.text === entry.text)
    );
  }
  return !CARD_CHOICE.test(entry.source);
}

/** A decision as decisions.md holds it: its heading, its field lines and its text. */
function decisionEntry(d: Decision): string {
  return renderDecisions([d]).replace(/^# Decisions\n\n/, "");
}

/** Points the files' new cards and runs at their plan item's new id. */
function renamePlanItems<T extends { plan_item?: string }>(
  entries: readonly T[],
  isNew: (e: T) => boolean,
  renames: Map<string, string>,
): T[] {
  if (renames.size === 0) return [...entries];
  return entries.map((e) => {
    const to = e.plan_item === undefined ? undefined : renames.get(e.plan_item);
    return to !== undefined && isNew(e) ? { ...e, plan_item: to } : e;
  });
}

/**
 * Merges the last synced state (`null` on a machine that never synced), the
 * files and the database by the rules of calls 351 to 353, and says what each
 * side must change and which conflicts to note. Running it again on its own
 * result changes nothing.
 */
export function mergeState(
  base: SyncedState | null,
  local: SyncedState,
  remote: RemoteState,
): MergeResult {
  const ctx: Context = { notes: [], renumbered: [] };
  const hasBase = base !== null;
  const { held: heldNumbers, ...remoteRest } = remote;
  const remoteState: SyncedState = remoteRest;
  const held = heldNumbers ?? {};
  const state: SyncedState = {
    agents: [],
    memory: [],
    decisions: [],
    parked: [],
    desk: [],
    runs: [],
  };

  const company = mergeList<Company>(
    { rules: COMPANY, key: () => COMPANY_KEY, id: () => COMPANY_KEY, kept: true, place: "tail" },
    hasBase,
    base?.company ? [base.company] : [],
    local.company ? [local.company] : [],
    remote.company ? [remote.company] : [],
    ctx,
  ).list[0];
  if (company !== undefined) state.company = company;

  const plan = mergePlan(base, local.plan, remote.plan, ctx);
  if (plan.plan !== undefined) state.plan = plan.plan;

  state.agents = mergeList<Agent>(
    { rules: AGENT, key: (a) => recordKey.agent(a.slug), id: (a) => a.slug, place: "sorted" },
    hasBase,
    (base?.agents ?? []).map(wireAgent),
    local.agents.map(wireAgent),
    remote.agents.map(wireAgent),
    ctx,
  ).list.map((agent) => {
    const unknown = local.agents.find((a) => a.slug === agent.slug)?.unknown;
    return unknown === undefined ? agent : { ...agent, unknown };
  });
  state.memory = mergeList<MemoryFile>(
    { rules: MEMORY, key: (m) => recordKey.memory(m.slug), id: (m) => m.slug, place: "sorted" },
    hasBase,
    base?.memory ?? [],
    local.memory,
    remote.memory,
    ctx,
  ).list;

  const decisions = numberedLog<Decision>(
    "D",
    DECISION,
    recordKey.decision,
    (d) => d.id,
    (d, id) => ({ ...d, id }),
    local.decisions,
    remote.decisions,
    held.decisions ?? [],
  );
  state.decisions = mergeList(
    {
      ...decisions,
      appendOnly: true,
      entryText: decisionEntry,
      sameIdentity: sameDecision,
      sameWithoutBase: (a, b) =>
        a.date === b.date && a.origin === b.origin && a.source === b.source,
      ownOnHeld: (d) => ownOnHeld(d, remote.decisions, held.decisions ?? []),
      settledSince: (lv, rv) =>
        sameDecision(lv, rv) && lv.confirmed === undefined && rv.confirmed !== undefined,
    },
    hasBase,
    base?.decisions ?? [],
    local.decisions,
    remote.decisions,
    ctx,
  ).list;

  state.parked = mergeList(
    {
      ...numberedLog<ParkedIdea>(
        "I",
        IDEA,
        recordKey.idea,
        (p) => p.id,
        (p, id) => ({ ...p, id }),
        local.parked,
        remote.parked,
        held.parked ?? [],
      ),
      sameIdentity: sameIdea,
    },
    hasBase,
    base?.parked ?? [],
    local.parked,
    remote.parked,
    ctx,
  ).list;

  // A new card or run of the files names its plan item by the item's new id.
  const baseCards = new Set((base?.desk ?? []).map((c) => c.code));
  const baseRuns = new Set((base?.runs ?? []).map((r) => r.id));
  const localDesk = renamePlanItems(
    local.desk,
    (c) => hasBase && !baseCards.has(c.code),
    plan.renames,
  );
  const localRuns = renamePlanItems(
    local.runs,
    (r) => hasBase && !baseRuns.has(r.id),
    plan.renames,
  );

  state.desk = mergeList(
    cardSpec(localDesk, remote),
    hasBase,
    base?.desk ?? [],
    localDesk,
    remote.desk,
    ctx,
  ).list;
  state.runs = mergeList(
    {
      ...numberedLog<Run>(
        "A",
        RUN,
        recordKey.run,
        (r) => r.id,
        (r, id) => ({ ...r, id }),
        localRuns,
        remote.runs,
        held.runs ?? [],
      ),
      sameIdentity: sameRun,
    },
    hasBase,
    base?.runs ?? [],
    localRuns,
    remote.runs,
    ctx,
  ).list;

  return {
    state,
    toRemote: diffStates(remoteState, state),
    toFiles: diffStates(local, state),
    notes: ctx.notes,
    renumbered: ctx.renumbered,
  };
}
